import { frameTime } from "@editagent/domain";
import type { MappedClip, TimelinePlan } from "./timeline-mapping.js";

export const AUDIO_RATE = 48000;
/** Sound of one used clip, in samples per channel. */
export interface TimelineAudioPart {
  readonly sourceId: string;
  readonly sourceStart: number;
  readonly outputStart: number;
  readonly samples: number;
  readonly gain: number;
  readonly rampIn: boolean;
  readonly rampOut: boolean;
}
/** The same sound goes on across the cut, as after a plain split, so a ramp would only add a dip.
 * Both the source and the timeline have to touch exactly: a gap shorter than a frame disappears
 * from the picture, but the sound would jump over it. */
function continues(left: MappedClip, right: MappedClip): boolean {
  const { clip } = left;
  return (
    left.layer === right.layer &&
    clip.sourceId === right.clip.sourceId &&
    clip.outPoint === right.clip.inPoint &&
    BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint) ===
      BigInt(right.clip.timelineStartUs) &&
    left.volume === right.volume
  );
}
/**
 * Every clip edge gets a ramp, except the timeline's own ends and continuous sound. Clips start on
 * whole frames, so a cut between two frames leaves up to a frame before the right clip's sound.
 * Continuous sound fills it: the left part then reaches the right part's first sample, and the
 * right part goes on at the next source sample.
 */
export function timelineAudio(
  plan: TimelinePlan,
  audioSources: ReadonlySet<string>,
): { readonly samples: number; readonly parts: readonly TimelineAudioPart[] } {
  const { numerator, denominator } = plan.timing.frameRate,
    rate = { numerator: BigInt(numerator), denominator: BigInt(denominator) };
  const atFrame = (frame: number) =>
    Number(
      (BigInt(frame) * BigInt(AUDIO_RATE) * rate.denominator + rate.numerator / 2n) /
        rate.numerator,
    );
  const atTime = (us: bigint) => Number((us * BigInt(AUDIO_RATE) + 500000n) / 1000000n);
  const samples = atFrame(plan.timing.durationInFrames);
  const parts: TimelineAudioPart[] = [];
  let previous: MappedClip | undefined;
  for (const m of plan.clips) {
    const { clip } = m;
    if (clip.sourceId === null || !audioSources.has(clip.sourceId)) continue;
    const left = parts.at(-1),
      joined = left !== undefined && previous !== undefined && continues(previous, m),
      outputStart = atFrame(m.from),
      sourceStart = joined
        ? left.sourceStart + outputStart - left.outputStart
        : atTime(
            BigInt(clip.inPoint) + frameTime(BigInt(m.from), rate) - BigInt(clip.timelineStartUs),
          ),
      // Whole frames can reach past the cut; the sound does not.
      length = Math.min(
        atFrame(m.from + m.durationInFrames) - outputStart,
        atTime(BigInt(clip.outPoint)) - sourceStart,
      );
    if (length < 1) continue;
    if (joined)
      parts[parts.length - 1] = {
        ...left,
        samples: outputStart - left.outputStart,
        rampOut: false,
      };
    parts.push({
      sourceId: clip.sourceId,
      sourceStart,
      outputStart,
      samples: length,
      gain: m.volume,
      rampIn: outputStart > 0 && !joined,
      rampOut: outputStart + length < samples,
    });
    previous = m;
  }
  return { samples, parts };
}
