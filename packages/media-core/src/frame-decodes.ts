/** Chooses what has to be decoded to reach single frames of a finished H.264 render. */
import { open, type FileHandle } from "node:fs/promises";
import { MediaProbeError } from "@editagent/domain";

/** One frame, in presentation order. */
export interface IndexedFrame {
  /** Decoding can start here. */
  readonly key: boolean;
  /** Other frames are predicted from it. The decoder can leave out a frame that is not. */
  readonly reference: boolean;
}
/** One FFmpeg process: it decodes from a keyframe up to the last of its frames. */
export interface FrameDecode {
  readonly keyframe: number;
  readonly referencesOnly: boolean;
  /** Ascending frame numbers, and their positions among the frames that are decoded. */
  readonly frames: readonly number[];
  readonly positions: readonly number[];
}
export const MAX_INDEXED_FRAMES = 108000;
/** Enough for `MAX_INDEXED_FRAMES` lines. */
export const MAX_PACKET_LIST_BYTES = 8388608;
const MAX_PACKET_BYTES = 67108864;
/** Starting a process costs about as much as decoding this many frames of 1080p. */
const PROCESS_COST_FRAMES = 8;
const MAX_PROCESSES = 128;

/** Reads the kind of every frame from the packet list of ffprobe and the file. No decoding. */
export async function readFrameIndex(file: string, packets: string, signal?: AbortSignal) {
  const invalid = () => new MediaProbeError("invalid_result"),
    lines = packets.trimEnd().split("\n"),
    frames: { pts: number; key: boolean; reference: boolean }[] = [];
  if (lines.length > MAX_INDEXED_FRAMES) throw invalid();
  const handle = await open(file, "r");
  try {
    let keyPts = -1;
    for (const line of lines) {
      signal?.throwIfAborted();
      const match = /^(\d{1,15}),(\d{1,9}),(\d{1,15}),([K_])[A-Z_]{1,7}$/.exec(line);
      if (!match) throw invalid();
      const [pts, size, at] = match.slice(1, 4).map(Number) as [number, number, number],
        key = match[4] === "K";
      if (key) keyPts = pts;
      // Every frame has to depend on the last keyframe only, so that a decode can start there.
      if (keyPts < 0 || pts < keyPts || size > MAX_PACKET_BYTES) throw invalid();
      frames.push({ pts, key, reference: await isReference(handle, at, at + size) });
    }
  } finally {
    await handle.close();
  }
  frames.sort((a, b) => a.pts - b.pts);
  // A frame number is only a position in the file when the render really has a constant rate.
  const step = (frames[1]?.pts ?? 1) - frames[0]!.pts;
  if (step < 1 || frames.some(({ pts }, i) => pts !== i * step)) throw invalid();
  return frames.map(({ key, reference }): IndexedFrame => ({ key, reference }));
}

/** Reads the header of the first slice: MP4 stores each NAL unit after its length in 4 bytes. */
async function isReference(handle: FileHandle, start: number, end: number): Promise<boolean> {
  const head = Buffer.alloc(5);
  for (let at = start, units = 0; at + 5 <= end && units < 32; units++) {
    if ((await handle.read(head, 0, 5, at)).bytesRead !== 5) break;
    const type = head[4]! & 31;
    if (type === 1 || type === 5) return (head[4]! & 96) !== 0;
    at += 4 + head.readUInt32BE(0);
  }
  throw new MediaProbeError("invalid_result");
}

/**
 * Splits ascending frame numbers into decodes. Each group of pictures is entered at its keyframe
 * and left after its last wanted frame. Where only reference frames are wanted, the others are not
 * decoded at all, which changes no pixel of the wanted ones. Neighbours share a process when a new
 * one would cost more than it saves, and always when there would be more than `maxProcesses`.
 */
export function planFrameDecodes(
  index: readonly IndexedFrame[],
  wanted: readonly number[],
  maxProcesses = MAX_PROCESSES,
): FrameDecode[] {
  const references = [0],
    keyframes: number[] = [];
  index.forEach(({ key, reference }, i) => {
    references.push(references[i]! + (reference ? 1 : 0));
    keyframes.push(key ? i : (keyframes[i - 1] ?? -1));
  });
  type Group = { keyframe: number; frames: number[]; referencesOnly: boolean };
  const count = (group: Group, end: number) =>
      group.referencesOnly ? references[end]! - references[group.keyframe]! : end - group.keyframe,
    cost = (group: Group) => count(group, group.frames.at(-1)! + 1),
    groups: Group[] = [];
  wanted.forEach((frame, i) => {
    const keyframe = keyframes[frame] ?? -1;
    if (keyframe < 0 || (i > 0 && frame <= wanted[i - 1]!))
      throw new Error("Frames to decode are not in the render or out of order.");
    const last = groups.at(-1),
      { reference } = index[frame]!;
    if (last?.keyframe === keyframe) {
      last.frames.push(frame);
      last.referencesOnly &&= reference;
    } else groups.push({ keyframe, frames: [frame], referencesOnly: reference });
  });
  const merge = (saving: number) => {
    const merged: Group[] = [];
    for (const group of groups) {
      const last = merged.at(-1);
      if (last) {
        const both = {
          keyframe: last.keyframe,
          frames: [...last.frames, ...group.frames],
          referencesOnly: last.referencesOnly && group.referencesOnly,
        };
        if (cost(both) - cost(last) - cost(group) <= saving) {
          merged[merged.length - 1] = both;
          continue;
        }
      }
      merged.push(group);
    }
    return merged;
  };
  let decodes = merge(PROCESS_COST_FRAMES);
  for (let saving = 2 * PROCESS_COST_FRAMES; decodes.length > maxProcesses; saving *= 2)
    decodes = merge(saving);
  return decodes.map((group) => ({
    ...group,
    positions: group.frames.map((frame) => count(group, frame)),
  }));
}
