import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as mediaCore from "./index.js";
import {
  FFMPEG_FILTER_ALLOWLIST,
  FfmpegError,
  FfmpegExecutor,
  buildCutRenderArgs,
  buildDerivativePreset,
  buildFfmpegArgs,
  buildLoudnessMeasureArgs,
  buildSandboxDecodeArgs,
  buildVideoEditArgs,
  buildVideoPreset,
  localMediaPath,
  validateFilterGraph,
  type CutRenderRecipe,
  type EditSource,
  type VideoEdit,
} from "./index.js";

const audio = require.resolve("../fixtures/media/audio.wav");

/** Passing admission is observable without FFmpeg: only then is the missing runtime launched. */
async function assertAdmitted(args: readonly string[], label: string): Promise<void> {
  await assert.rejects(
    new FfmpegExecutor().execute(args, { executable: "/missing-runtime", timeoutMs: 5000 }),
    (e: unknown) => {
      assert.ok(e instanceof FfmpegError, `${label}: ${String(e)}`);
      assert.equal(e.code, "unavailable", label);
      return true;
    },
  );
}
async function assertRefused(args: readonly string[], label: string): Promise<void> {
  let launched = false;
  await assert.rejects(
    new FfmpegExecutor().execute(args, {
      timeoutMs: 5000,
      onProcess: () => {
        launched = true;
      },
    }),
    (e: unknown) => {
      assert.ok(!(e instanceof FfmpegError), `${label} reached the runtime: ${String(e)}`);
      return true;
    },
    label,
  );
  assert.equal(launched, false, label);
}

const source: EditSource = {
  path: "/tmp/source.mp4",
  width: 1920,
  height: 1080,
  durationUs: 2000000n,
  frameRate: { numerator: 30, denominator: 1 },
  hasAudio: true,
  frameCount: 60,
  audioSamples: 96000n,
};
const loudness = { targetLufs: -23, truePeakDb: -1, loudnessRange: 7 };
const RATES = [
  [1, 1],
  [24000, 1001],
  [25, 1],
  [30000, 1001],
  [60000, 1001],
  [60, 1],
] as const;

function editArgs(): (readonly string[])[] {
  const all: (readonly string[])[] = [];
  const edits: VideoEdit[] = [
    { operation: "crop_video", x: 0, y: 0, width: 2, height: 2 },
    { operation: "crop_video", x: 640, y: 360, width: 1280, height: 720 },
    { operation: "resize_video", width: 2, height: 2 },
    { operation: "resize_video", width: 4096, height: 2024 },
    { operation: "normalize_audio", targetLufs: -36, truePeakDb: -6, loudnessRange: 1 },
    {
      operation: "normalize_audio",
      targetLufs: -14.5,
      truePeakDb: -1.25,
      loudnessRange: 20,
      measured: { integrated: -100, range: 0, peak: 30, threshold: -70.01, offset: -0.35 },
    },
  ];
  for (let numerator = 1; numerator <= 16; numerator++)
    for (let denominator = 1; denominator <= 16; denominator++)
      if (numerator / denominator >= 0.25 && numerator / denominator <= 4)
        edits.push({ operation: "change_speed", numerator, denominator });
  for (const [numerator, denominator] of RATES)
    for (const hasAudio of [true, false])
      for (const edit of edits) {
        if (edit.operation === "normalize_audio" && !hasAudio) continue;
        const frameCount = Math.max(1, Math.floor((2 * numerator) / denominator));
        const durationUs = BigInt(Math.round((frameCount * 1000000 * denominator) / numerator));
        const audioSamples = (durationUs * 48000n) / 1000000n;
        const frameRate = { numerator, denominator };
        all.push(
          buildVideoEditArgs(
            { ...source, frameRate, hasAudio, frameCount, durationUs, audioSamples },
            edit,
            "/tmp/output.mp4",
          ),
        );
      }
  return all;
}
function cutArgs(): (readonly string[])[] {
  const base: CutRenderRecipe = {
    segments: [],
    width: 1920,
    height: 1080,
    frameRate: { numerator: 30, denominator: 1 },
    totalFrames: 1,
    background: "#0aF9b3",
    output: "/tmp/output.mp4",
  };
  const all: (readonly string[])[] = [];
  for (const [numerator, denominator] of RATES)
    for (const frames of [1, 10])
      for (const hasAudio of [true, false]) {
        const at = (frame: number) => BigInt(Math.round((frame * 1e6 * denominator) / numerator));
        const media = (fromFrame: number, start: number) => ({
          path: "/tmp/source.mp4",
          fromFrame,
          frames,
          sourceStartUs: at(start),
          sourceEndUs: at(start + frames),
          hasAudio,
        });
        const frameRate = { numerator, denominator };
        all.push(
          buildCutRenderArgs({
            ...base,
            frameRate,
            totalFrames: frames,
            segments: [media(0, 0)],
          }),
          buildCutRenderArgs({
            ...base,
            frameRate,
            totalFrames: frames * 4,
            segments: [
              media(0, 20),
              { fromFrame: frames, frames, hasAudio: false },
              media(frames * 2, 5),
              media(frames * 3, 20),
            ],
          }),
        );
      }
  // Largest admitted plan: eight media inputs, nine gaps.
  all.push(
    buildCutRenderArgs({
      ...base,
      totalFrames: 170,
      segments: Array.from({ length: 17 }, (_, i) =>
        i % 2
          ? {
              path: "/tmp/source.mp4",
              fromFrame: i * 10,
              frames: 10,
              sourceStartUs: 0n,
              sourceEndUs: 333333n,
              hasAudio: true,
            }
          : { fromFrame: i * 10, frames: 10, hasAudio: false },
      ),
    }),
  );
  return all;
}
function derivativeArgs(): (readonly string[])[] {
  const all: (readonly string[])[] = [];
  for (const sourceDurationUs of ["1", "41667", "5000000", "1799999999", "1800000000"]) {
    const end = Number(sourceDurationUs);
    for (const variant of ["proxy", "asr", "mix", "poster", "sprite"] as const)
      for (const count of variant === "sprite" ? [1, 7, 20] : [1])
        all.push(
          buildDerivativePreset("/tmp/source", "/tmp/out", {
            variant,
            parameters: {
              sourceDurationUs,
              timestampUs: Math.floor(end / 2),
              timestampsUs: Array.from({ length: count }, (_, i) =>
                Math.floor(((2 * i + 1) * end) / (2 * count)),
              ),
              columns: Math.min(count, 5),
              rows: Math.ceil(count / 5),
            },
          }),
        );
  }
  return all;
}
/** Every exported argv builder. A new one fails the completeness test until it is added here. */
const BUILDERS: Record<string, () => (readonly string[])[]> = {
  buildFfmpegArgs: () => [
    buildFfmpegArgs({ input: { path: audio }, output: { format: "null", maps: ["0:a:0"] } }),
    ...[
      { noiseDb: -100, durationUs: 1n, rate: 8000 },
      { noiseDb: -60, durationUs: 200000n, rate: 48000 },
      { noiseDb: -0.5, durationUs: 1800000000n, rate: 192000 },
    ].map(({ noiseDb, durationUs, rate }) =>
      buildFfmpegArgs({
        input: { path: audio, format: "wav" },
        output: {
          format: "f32le",
          maps: ["0:a:0"],
          audioEncoder: "pcm_f32le",
          audioFilters: [
            { kind: "silencedetect", noiseDb, durationUs },
            { kind: "ebur128" },
            { kind: "aresample", rate },
          ],
        },
      }),
    ),
  ],
  buildVideoPreset: () => [
    buildVideoPreset("preview", "/tmp/in.mp4", "/tmp/out.mp4"),
    buildVideoPreset("social1080p", "/tmp/in.mp4", "/tmp/out.mp4"),
  ],
  buildDerivativePreset: derivativeArgs,
  buildSandboxDecodeArgs: () => [
    buildSandboxDecodeArgs("/tmp/in", "/tmp/out.mp4", "mov"),
    buildSandboxDecodeArgs("/tmp/in", "/tmp/out.mp4", "matroska"),
  ],
  buildCutRenderArgs: cutArgs,
  buildVideoEditArgs: editArgs,
  buildLoudnessMeasureArgs: () => [
    buildLoudnessMeasureArgs(source, { targetLufs: -23, truePeakDb: -1, loudnessRange: 7 }),
    buildLoudnessMeasureArgs(source, { targetLufs: -14, truePeakDb: -6, loudnessRange: 20 }),
  ],
};
test("the builder corpus covers every exported FFmpeg argv builder", () => {
  assert.deepEqual(
    Object.keys(mediaCore)
      .filter((name) => /^build.*(?:Args|Preset)$/.test(name))
      // FFprobe has its own adapter, takes no filter graph and never reaches this executor.
      .filter((name) => name !== "buildFfprobeArgs")
      .sort(),
    Object.keys(BUILDERS).sort(),
  );
});
for (const [name, build] of Object.entries(BUILDERS))
  test(`every ${name} graph passes the filter policy and executor admission`, async () => {
    let graphs = 0;
    for (const args of build()) {
      for (const [i, arg] of args.entries())
        if (["-af", "-vf", "-filter_complex"].includes(arg)) {
          graphs++;
          assert.doesNotThrow(
            () => validateFilterGraph(args[i + 1]!, arg === "-filter_complex"),
            args[i + 1],
          );
        }
      await assertAdmitted(args, args.join(" "));
    }
    assert.ok(graphs > 0);
  });

test("every allowlisted filter rejects appended file, sink, command and unknown options", () => {
  const legitimate: Record<(typeof FFMPEG_FILTER_ALLOWLIST)[number], string> = {
    silencedetect: "silencedetect=noise=-60dB:d=0.2",
    ebur128: "ebur128=peak=true:framelog=info",
    aresample: "aresample=async=1:first_pts=0",
    scale: "scale=320:180:force_original_aspect_ratio=decrease",
    setsar: "setsar=1",
    tpad: "tpad=stop_mode=clone:stop_duration=1",
    trim: "trim=end_frame=10",
    setpts: "setpts=PTS-STARTPTS",
    fps: "fps=fps=30:start_time=0:round=near",
    atrim: "atrim=end_sample=48000",
    asetpts: "asetpts=N/SR/TB",
    apad: "apad=whole_len=48000",
    pad: "pad=320:180:(ow-iw)/2:(oh-ih)/2",
    select: "select='eq(n,1)+eq(n,2)'",
    tile: "tile=5x4:nb_frames=20",
    concat: "concat=n=2:v=1:a=0",
    color: "color=c=0x000000:s=320x180:r=30",
    anullsrc: "anullsrc=r=48000:cl=stereo",
    aformat: "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
    volume: "volume=0.5",
    settb: "settb=expr=1/30",
    asettb: "asettb=1/48000",
    crop: "crop=320:180:0:0",
    atempo: "atempo=2",
    loudnorm: "loudnorm=I=-23:LRA=7:TP=-1:print_format=json",
    acrossfade: "acrossfade=d=0.005:o=0:c1=tri:c2=tri",
    afade: "afade=t=in:ss=0:ns=240:curve=tri",
  };
  for (const name of FFMPEG_FILTER_ALLOWLIST) {
    const graph = legitimate[name];
    assert.doesNotThrow(() => validateFilterGraph(graph), graph);
    for (const suffix of [
      ":filename=/etc/passwd",
      ":file=/tmp/sink",
      ":stats_file=/tmp/sink",
      ":metadata=1",
      ":video=1",
      ":commands=/tmp/commands",
      ":bind_address=tcp\\://*\\:5555",
      ":enable='between(t,0,1)'",
      ":eval=frame",
      ":x=y",
      "/etc/passwd",
      ",movie=/etc/passwd",
      ",amovie=/etc/passwd",
      ",sendcmd=f=/tmp/commands",
      ",zmq",
      ",ametadata=mode=print:file=/tmp/sink",
      "[out]",
      "@name",
    ])
      assert.throws(() => validateFilterGraph(graph + suffix), graph + suffix);
    assert.throws(() => validateFilterGraph(graph.replace(name, `${name}@id`)), name);
    assert.throws(() => validateFilterGraph(`${graph};${graph}`), name);
    assert.throws(() => validateFilterGraph(`[0:v]${graph};amovie=/etc/passwd[a]`, true), name);
    assert.throws(() => validateFilterGraph(`sws_flags=bilinear;${graph}`, true), name);
  }
});
test("filters that read files, open sockets, write sinks or take commands are never admitted", () => {
  for (const name of [
    "movie",
    "amovie",
    "sendcmd",
    "asendcmd",
    "zmq",
    "azmq",
    "metadata",
    "ametadata",
    "drawtext",
    "subtitles",
    "ass",
    "lut3d",
    "lut1d",
    "haldclut",
    "psnr",
    "ssim",
    "vmafmotion",
    "libvmaf",
    "vidstabdetect",
    "vidstabtransform",
    "frei0r",
    "ladspa",
    "lv2",
    "sofalizer",
    "arnndn",
    "signature",
    "geq",
    "aeval",
    "constructor",
    "toString",
  ])
    for (const graph of [name, `${name}=1`, `${name}=file=/tmp/sink`, `setsar=1,${name}=1`])
      for (const complex of [true, false])
        assert.throws(() => validateFilterGraph(graph, complex), graph);
});

test("QA42 F1 every other route to a filter graph is refused before launch", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ffmpeg-filter-route-"));
  const sink = path.join(directory, "sink");
  const script = path.join(directory, "graph");
  const graph = `ametadata=mode=print:file=${sink}`;
  const named = `[0:a]${graph}[o]`;
  const before = ["-hide_banner", "-nostdin", "-protocol_whitelist", "file"];
  const input = [...before, "-i", audio];
  const after = ["-f", "null", "-"];
  try {
    await writeFile(script, graph);
    const map = ["-map", "[o]"];
    const routes: (readonly string[])[] = [
      ["-af", graph],
      ["-vf", graph],
      ["-filter_complex", named, ...map],
      ["-af:0", graph],
      ["-af:a", graph],
      ["-vf:v", graph],
      ["-filter", graph],
      ["-filter:a", graph],
      ["-filter:v", graph],
      ["-filter:a:0", graph],
      ["-lavfi", named, ...map],
      ["-lavfi:0", named, ...map],
      ["-filter_complex:0", named, ...map],
      ["-filter_script", script],
      ["-filter_script:a", script],
      ["-filter_script:v", script],
      ["-filter_complex_script", script, ...map],
      ["-/af", script],
      ["-/filter:a", script],
      ["-/filter_complex", script, ...map],
      ["--af", graph],
      ["--filter:a", graph],
      // A validated graph must not hide a second, unvalidated one.
      ["-af", "aresample=16000", "-af:a", graph],
      ["-af", "aresample=16000", "-filter:a", graph],
      // Only the exact validated spellings are admitted, even for a harmless graph.
      ["-filter:a", "aresample=16000"],
      // A graph option without a graph.
      ["-af"],
    ].map((route) => [...input, ...route, ...after]);
    // The lavfi demuxer is a filter graph in input position.
    for (const option of [
      ["-graph", `sine=d=0.1,${graph}`],
      ["-graph_file", script],
      ["-graph_file:0", script],
      [],
    ])
      routes.push([...before, "-f", "lavfi", ...option, "-i", audio, ...after]);
    routes.push([...before, "-graph", graph, "-i", audio, ...after]);
    for (const args of routes) {
      await assertRefused(args, args.join(" "));
      await assert.rejects(access(sink), args.join(" "));
    }
    // Control: the refused payload is real, so the refusal is what protects the sink.
    execFileSync("ffmpeg", ["-v", "error", ...input, "-filter:a", graph, ...after]);
    await access(sink);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("filter thread bounds are still admitted", async () => {
  for (const option of ["-filter_threads", "-filter_complex_threads"])
    await assertAdmitted(
      ["-protocol_whitelist", "file", option, "1", "-i", audio, "-f", "null", "-"],
      option,
    );
});

test("QA42 F2 protocol option blocks fail while ordinary punctuation stays usable", async () => {
  for (const file of [
    // FFmpeg's own subfile dispatch: the character after the comma is the separator.
    "/x/subfile,,start,0,end,0,,:/etc/passwd",
    "/x/subfile,/start/0/end/0//:/etc/passwd",
    "/x/subfile,;start;0;end;0;;:clip.mp4",
    "/x/SubFile,,start,0,end,0,,:/etc/passwd",
    "/subfile,,start,0,end,0,,:/etc/passwd",
    "/x/subfile,",
    // Option blocks on any other scheme.
    "/x/crypto,,key,00,iv,00,,:/etc/passwd",
    "/x/http,,method,PUT,,:evil",
    "/x/concat+file:a",
    "/x//concat:a|b",
    "/concat:a|b",
    "/x/hls+https:evil",
    "/x/a/b/pipe:0",
  ]) {
    assert.throws(() => localMediaPath(file), file);
    assert.throws(() => buildSandboxDecodeArgs(file, "/tmp/out", "mov"), file);
    assert.throws(() => buildVideoPreset("preview", "/tmp/in", file), file);
    assert.throws(() => buildLoudnessMeasureArgs({ ...source, path: file }, loudness), file);
    await assertRefused(
      ["-protocol_whitelist", "file", "-i", file, "-f", "null", "-"],
      `input ${file}`,
    );
    await assertRefused(["-protocol_whitelist", "file", "-i", audio, file], `output ${file}`);
  }
  for (const file of [
    "/tmp/render-Ab12/source.bin",
    "/tmp/editagent-probe-x/derivatives-y/proxy.mp4",
    "/tmp/clip,final.mp4",
    "/tmp/a,b/c,d.wav",
    "/tmp/16:9 crop.mp4",
    "/tmp/subfile.mp4",
    "/tmp/my subfile,1.mp4",
    "/tmp/a|b;c[d]'e.wav",
    "/tmp/مقطع، نهائي.mp4",
    "/tmp/quote'colon:comma,semi;[a]\\.wav",
  ])
    assert.equal(localMediaPath(file), file);
});
