import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildContactSheetArgs,
  buildFrameExtractionArgs,
  drawContactSheetLabel,
} from "./contact-sheet.js";
import { validateFilterGraph } from "./ffmpeg-builder.js";
import { FfmpegExecutor } from "./ffmpeg-executor.js";
import { FFprobeMediaProbe } from "./ffprobe-adapter.js";
import { planFrameDecodes } from "./frame-decodes.js";

const CELL = { width: 320, pictureHeight: 180, labelHeight: 36 };
/** Decodes a picture to RGB with the FFmpeg on the test host. */
const pixels = (file: string) =>
  execFileSync(
    "ffmpeg",
    ["-loglevel", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 1 << 26 },
  );

test("labels draw exact glyphs and refuse text that does not fit or has no glyph", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "sheet-label-"));
  try {
    const file = path.join(work, "label.png");
    await writeFile(file, drawContactSheetLabel(CELL, ["1", "L"]));
    const rgb = pixels(file);
    assert.equal(rgb.length, 320 * 36 * 3);
    const lit = (x: number, y: number) => rgb[(y * 320 + x) * 3] === 255;
    const glyph = (left: number, top: number) =>
      Array.from({ length: 7 }, (_, y) =>
        Array.from({ length: 5 }, (_, x) => (lit(left + 2 * x, top + 2 * y) ? "#" : ".")).join(""),
      );
    assert.deepEqual(glyph(4, 4), ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."]);
    assert.deepEqual(glyph(4, 20), ["#....", "#....", "#....", "#....", "#....", "#....", "#####"]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  assert.throws(() => drawContactSheetLabel(CELL, ["0".repeat(27), ""]), /too long/);
  for (const bad of ["a", "é", "\n", "constructor"])
    assert.throws(() => drawContactSheetLabel(CELL, [bad, ""]), /Unsupported/);
});

test("recipes are fixed argument lists within the executor's limits", () => {
  const decode = {
      keyframe: 15,
      referencesOnly: true,
      frames: [15, 16, 90],
      positions: [0, 1, 50],
    },
    extraction = {
      input: "/tmp/render.mp4",
      output: "/tmp/frames.mkv",
      decode,
      frameRate: { numerator: 30000, denominator: 1001 },
      cell: CELL,
    };
  const args = buildFrameExtractionArgs(extraction),
    before = args.slice(0, args.indexOf("-i"));
  // Half a frame after keyframe 15: 15.5 * 1001 / 30000 s, in whole microseconds.
  assert.equal(before[before.indexOf("-ss") + 1], "0.517183");
  assert.ok(before.includes("-noaccurate_seek"));
  assert.equal(before[before.indexOf("-skip_frame") + 1], "noref");
  assert.match(
    args[args.indexOf("-vf") + 1]!,
    /^select='\(between\(n,0,0\)\+between\(n,1,1\)\+between\(n,50,50\)\)',scale=320:180:/,
  );
  const whole = buildFrameExtractionArgs({
    ...extraction,
    decode: { ...decode, keyframe: 0, referencesOnly: false },
  });
  assert.equal(whole.includes("-ss") || whole.includes("-skip_frame"), false);
  // The largest run still fits the filter policy.
  buildFrameExtractionArgs({
    ...extraction,
    decode: { ...decode, positions: Array.from({ length: 1024 }, (_, i) => 100 + i * 100) },
  });
  for (const positions of [[], [3, 3], [4, 3], [-1], [1.5], [108000]])
    assert.throws(() =>
      buildFrameExtractionArgs({ ...extraction, decode: { ...decode, positions } }),
    );
  for (const keyframe of [-1, 1.5, 108000])
    assert.throws(() =>
      buildFrameExtractionArgs({ ...extraction, decode: { ...decode, keyframe } }),
    );
  assert.throws(() => buildFrameExtractionArgs({ ...extraction, input: "http://x/render.mp4" }));

  const picture = { file: "/tmp/frames.mkv", index: 1023, label: "/tmp/label.png" },
    sheet = { columns: 4, cell: CELL, output: "/tmp/sheet.jpg" };
  const full = buildContactSheetArgs({ ...sheet, pictures: Array(12).fill(picture) });
  assert.ok(full.length <= 256);
  assert.throws(() => buildContactSheetArgs({ ...sheet, pictures: Array(13).fill(picture) }));
  assert.throws(() => buildContactSheetArgs({ ...sheet, pictures: [] }));
  assert.throws(() =>
    buildContactSheetArgs({
      ...sheet,
      cell: { ...CELL, pictureHeight: 181 },
      pictures: [picture],
    }),
  );
});

test("the filter policy admits only the bounded strip walk and frame padding", () => {
  validateFilterGraph("crop=320:36:0:n*36,tpad=stop_mode=clone:stop=4");
  for (const bad of [
    "crop=320:36:n*36:0",
    "crop=320:36:0:n*0",
    "crop=320:36:0:n*100",
    "crop=320:36:0:n*36+t",
    "crop=320:36:0:random(1)",
    "tpad=stop_mode=clone",
    "tpad=stop_mode=clone:stop=-1",
    "tpad=stop_mode=clone:stop=21",
    "tpad=stop_mode=add:stop=4",
    "tpad=stop=4",
  ])
    assert.throws(() => validateFilterGraph(bad), bad);
});

test("a sheet has each picture in colour above its own label, in reading order", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "sheet-grid-"));
  try {
    const colours = ["red", "lime", "blue", "yellow", "white"],
      render = path.join(work, "render.mp4"),
      frames = path.join(work, "frames.mkv"),
      output = path.join(work, "sheet.jpg"),
      ffmpeg = new FfmpegExecutor();
    execFileSync("ffmpeg", [
      ...["-loglevel", "error", "-y"],
      ...colours.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:s=320x180:r=30:d=0.1`]),
      ...["-filter_complex", "concat=n=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", render],
    ]);
    const [decode, ...others] = planFrameDecodes(
      await new FFprobeMediaProbe().indexFrames({ filePath: render }),
      colours.map((_, i) => 3 * i),
    );
    assert.equal(others.length, 0);
    await ffmpeg.execute(
      buildFrameExtractionArgs({
        input: render,
        output: frames,
        decode: decode!,
        frameRate: { numerator: 30, denominator: 1 },
        cell: CELL,
      }),
      { timeoutMs: 30000 },
    );
    const pictures = [];
    for (const index of colours.keys()) {
      const label = path.join(work, `label-${index}.png`);
      await writeFile(label, drawContactSheetLabel(CELL, [String(index), "CUT"]));
      pictures.push({ file: frames, index, label });
    }
    await ffmpeg.execute(buildContactSheetArgs({ pictures, columns: 4, cell: CELL, output }), {
      timeoutMs: 30000,
    });
    const rgb = pixels(output);
    assert.equal(rgb.length, 1280 * 432 * 3);
    const at = (x: number, y: number) =>
      [...rgb.subarray((y * 1280 + x) * 3, (y * 1280 + x) * 3 + 3)].map((v) => v > 127);
    const expected = [
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [true, true, false],
      [true, true, true],
    ];
    for (const [i, colour] of expected.entries()) {
      const left = (i % 4) * 320,
        top = Math.floor(i / 4) * 216;
      // Top, middle and bottom: every strip of the picture is in its place.
      for (const y of [4, 90, 176]) assert.deepEqual(at(left + 160, top + y), colour, `${i} ${y}`);
      const label = pixels(path.join(work, `label-${i}.png`));
      let wrong = 0;
      for (let y = 0; y < 36; y++)
        for (let x = 0; x < 320; x++)
          if (at(left + x, top + 180 + y)[0] !== label[(y * 320 + x) * 3]! > 127) wrong++;
      assert.ok(wrong < 12, `label ${i} differs in ${wrong} pixels`);
    }
    // The rest of the last row stays empty.
    assert.deepEqual(at(700, 300), [false, false, false]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
