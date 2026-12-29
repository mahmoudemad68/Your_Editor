import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MediaProbeError } from "@editagent/domain";
import { buildFrameExtractionArgs } from "./contact-sheet.js";
import { FfmpegExecutor } from "./ffmpeg-executor.js";
import { FFprobeMediaProbe } from "./ffprobe-adapter.js";
import { planFrameDecodes, type IndexedFrame } from "./frame-decodes.js";

/** Keyframes every `gop` frames; every third frame after one is not a reference. */
const render = (length: number, gop: number): IndexedFrame[] =>
  Array.from({ length }, (_, i) => ({ key: i % gop === 0, reference: (i % gop) % 3 !== 2 }));

test("a decode starts at the keyframe and leaves out frames that nothing needs", () => {
  const index = render(1250, 250);
  assert.deepEqual(planFrameDecodes(index, [252, 720, 744, 750, 1100]), [
    // 252 itself is not a reference, so this group is decoded in full.
    { keyframe: 250, referencesOnly: false, frames: [252], positions: [2] },
    // Only a few frames lie between 744 and the next keyframe, so the decode goes on.
    {
      keyframe: 500,
      referencesOnly: true,
      frames: [720, 744, 750],
      positions: [220 - 73, 244 - 81, 250 - 83],
    },
    { keyframe: 1000, referencesOnly: true, frames: [1100], positions: [100 - 33] },
  ]);
  assert.throws(() => planFrameDecodes(index, [1250]));
  assert.throws(() => planFrameDecodes(index, [5, 5]));
  assert.throws(() => planFrameDecodes([{ key: false, reference: true }], [0]));
});

test("the number of processes is bounded, and every frame is still wanted once", () => {
  const index = render(108000, 20),
    wanted = Array.from({ length: 900 }, (_, i) => 5 + 120 * i),
    free = planFrameDecodes(index, wanted, 1000);
  assert.equal(free.length, 900);
  for (const limit of [128, 7, 1]) {
    const decodes = planFrameDecodes(index, wanted, limit);
    assert.ok(decodes.length <= limit);
    assert.deepEqual(
      decodes.flatMap((d) => d.frames),
      wanted,
    );
  }
  assert.ok(planFrameDecodes(index, wanted).length <= 128);
});

async function withRender(
  options: readonly string[],
  run: (file: string, work: string) => Promise<void>,
) {
  const work = await mkdtemp(path.join(tmpdir(), "frame-decodes-")),
    file = path.join(work, "render.mp4");
  try {
    execFileSync("ffmpeg", [
      ...["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30000/1001"],
      ...["-frames:v", "300", "-c:v", "libx264", "-pix_fmt", "yuv420p", ...options, file],
    ]);
    await run(file, work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
const planes = (file: string) =>
  execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-f", "rawvideo", "-"], {
    maxBuffer: 1 << 28,
  });

test("seeked pictures are bit-exact on both sides of keyframes and for every kind of frame", () =>
  withRender(["-bf", "3", "-g", "100", "-sc_threshold", "0"], async (file, work) => {
    const index = await new FFprobeMediaProbe().indexFrames({ filePath: file }),
      all = planes(file),
      size = (320 * 180 * 3) / 2,
      kind = (reference: boolean) =>
        index.flatMap((f, i) => (f.reference === reference && i > 210 ? [i] : []));
    assert.equal(all.length, 300 * size);
    assert.deepEqual(
      index.flatMap((f, i) => (f.key ? [i] : [])),
      [0, 100, 200],
    );
    const references = kind(true).slice(20, 24),
      others = kind(false).slice(20, 24);
    assert.equal(others.length, 4);
    for (const wanted of [[99], [100], [101], [99, 100], [0, 199, 200, 299], references, others])
      for (const [i, decode] of planFrameDecodes(index, wanted).entries()) {
        const output = path.join(work, `${wanted.join("-")}.${i}.mkv`);
        await new FfmpegExecutor().execute(
          buildFrameExtractionArgs({
            input: file,
            output,
            decode,
            frameRate: { numerator: 30000, denominator: 1001 },
            cell: { width: 320, pictureHeight: 180, labelHeight: 36 },
          }),
          { timeoutMs: 30000 },
        );
        const got = planes(output);
        assert.equal(got.length, decode.frames.length * size);
        decode.frames.forEach((frame, at) =>
          assert.ok(
            got
              .subarray(at * size, (at + 1) * size)
              .equals(all.subarray(frame * size, (frame + 1) * size)),
            `frame ${frame}`,
          ),
        );
      }
    assert.ok(planFrameDecodes(index, references).every((d) => d.referencesOnly));
    assert.ok(planFrameDecodes(index, others).every((d) => !d.referencesOnly));
  }));

test("a file whose frames cannot be found by number is refused", async () => {
  const refused = (file: string) =>
    assert.rejects(new FFprobeMediaProbe().indexFrames({ filePath: file }), MediaProbeError);
  await withRender(
    ["-vf", "select='not(eq(n,100))'", "-fps_mode", "vfr", "-frames:v", "200"],
    refused,
  );
  // Frames shown before a keyframe but stored after it need the group of pictures before it.
  await withRender(["-bf", "3", "-g", "50", "-x264-params", "open-gop=1"], refused);
});
