/** US-413: the B-roll that insert-broll proposes, as the viewer sees it. The tool runs in the real
 * executor, and the composition, the soundtrack and the encoder settings of the render worker make a
 * real MP4 in Chrome. Every frame of it is then measured. Nothing here needs a service.
 *
 * The one part that differs from the worker is the browser: it starts the pinned one of its image,
 * and this test the Chrome of the host. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  Clip,
  Timeline,
  Track,
  applyCommand,
  frameRate,
} from "../../packages/domain/dist/index.js";
import {
  INSERT_BROLL_TOOL,
  ToolExecutor,
  ToolRegistry,
  registerBrollTool,
} from "../../packages/tool-sdk/dist/index.js";
import { MemoryAudit } from "../../packages/tool-sdk/dist/test-support.js";

const root = path.resolve(import.meta.dirname, "../..");
const render = createRequire(path.join(root, "workers/render-worker/package.json"));
const { mapTimeline, timelineCompositionProps } = render("@editagent/composition");
const { openBrowser, renderMedia, selectComposition } = render("@remotion/renderer");
const { parseRenderInput } = render("./dist/infrastructure/contract.js");
const { verifyStaged } = render("./dist/infrastructure/verified-assets.js");
const { stagedAudioSources } = render("./dist/infrastructure/audio-contract.js");
const { renderAudioMix } = render("./dist/infrastructure/audio-mix.js");
const { startBundleServer } = render("./dist/infrastructure/local-bundle-server.js");
const { exactEncoderTiming } = render("./dist/infrastructure/encoder-timing.js");
const { profileEncoder } = render("./dist/application/render-profile.js");
const { renderEngine } = render("./dist/application/strategy-selection.js");
const { validateOutput } = render("./dist/infrastructure/probe-output.js");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const id = (n) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [owner, project, timelineId, picture, speaker, ocean, chart] = [1, 2, 3, 4, 5, 6, 7].map(id);
const signal = new globalThis.AbortController().signal;
const FPS = 25,
  SECONDS = 24,
  [WIDTH, HEIGHT] = [180, 320];
const us = (seconds) => String(Math.round(seconds * 1e6));
/** Words of 300 ms, 100 ms apart. */
const say = (at, text) =>
  text.split(" ").map((word, i) => ({
    text: word,
    startUs: BigInt(us(at + i * 0.4)),
    endUs: BigInt(us(at + i * 0.4 + 0.3)),
  }));
const WORDS = [
  // The hook names the ocean too.
  ...say(0, "Nobody tells you this about the ocean."),
  ...say(6, "We sailed across the deep blue ocean."),
  ...say(15, "The salary chart grew for ten years."),
];
/** The square of the still picture is this part of its height. */
const SQUARE = 0.25;

const work = realpathSync(mkdtempSync(path.join(tmpdir(), "us413-render-")));
const at = (name) => path.join(work, name);
let snapshot, frames;

function ffmpeg(...args) {
  const done = spawnSync(FFMPEG, ["-hide_banner", "-v", "error", "-nostdin", "-y", ...args], {
    maxBuffer: 2 ** 28,
    timeout: 120_000,
  });
  assert.equal(done.status, 0, String(done.stderr));
  return done.stdout;
}
/** The staged name of a file is its content. */
function staged(sourceId, kind, durationUs, name) {
  const bytes = readFileSync(at(name)),
    sha256 = createHash("sha256").update(bytes).digest("hex"),
    asset = { sourceId, kind, durationUs, sha256, byteSize: bytes.length };
  asset.name = sha256 + path.extname(name);
  renameSync(at(name), at(asset.name));
  return asset;
}
/** What the tool proposes when the registry holds one video and one still picture. */
async function propose() {
  const current = new Timeline(timelineId, project, "0", {
    composition: {
      width: WIDTH,
      height: HEIGHT,
      frameRate: frameRate(BigInt(FPS), 1n),
      durationUs: BigInt(us(SECONDS)),
    },
    sources: [{ id: speaker, kind: "video", durationUs: us(SECONDS) }],
    tracks: [
      new Track(picture, timelineId, "video", [
        new Clip(id(10), picture, "0", us(SECONDS), { sourceId: speaker }),
      ]),
    ],
  });
  const authority = { authorize: async () => undefined, timeline: async () => current };
  const registry = registerBrollTool(
    new ToolRegistry(),
    authority,
    {
      broll: async () => ({ durationUs: us(SECONDS), words: WORDS, faces: [] }),
    },
    {
      async find(_project, text) {
        const base = { byteSize: 1000n };
        if (/ocean/.test(text))
          return [
            {
              ...base,
              assetId: ocean,
              kind: "video",
              durationUs: 4_000_000n,
              width: 320,
              height: 180,
            },
          ];
        return /chart/.test(text)
          ? [{ ...base, assetId: chart, kind: "image", durationUs: null, width: 640, height: 360 }]
          : [];
      },
    },
  );
  const { commands } = await new ToolExecutor(
    registry,
    authority,
    new MemoryAudit(),
  ).executeWithIdentity(
    id(100),
    {
      ...INSERT_BROLL_TOOL,
      callerId: owner,
      projectId: project,
      resource: { kind: "timeline", id: timelineId },
      input: {
        density: "full",
        sources: [
          { assetId: speaker, sourceSha256: "a".repeat(64), analysisSha256: "b".repeat(64) },
        ],
      },
    },
    "no_run",
  );
  assert.equal(commands.length, 1);
  return applyCommand(current, commands[0]).timeline.toSnapshot();
}
function chrome() {
  const found = [
    process.env.CHROME_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ].find((file) => file && existsSync(file));
  assert.ok(found, "google-chrome was not found. Set CHROME_PATH.");
  return found;
}
/** The steps of render-child.ts for a timeline without texts. */
async function renderTimeline(timeline, files) {
  const input = parseRenderInput({
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    props: {
      background: "#000000",
      captionStyle: { color: "#ffffff", background: "#000000", fontSize: 24, direction: "auto" },
      components: [],
      timeline,
    },
    correlationId: "us-413",
  });
  // FFmpeg alone draws no overlay.
  assert.equal(renderEngine(input), "remotion");
  const { assets } = await verifyStaged(input, files, [], work, signal),
    audible = await stagedAudioSources(input, assets, work, signal),
    plan = mapTimeline(input),
    audioMix = await renderAudioMix(plan, assets, audible, work, signal),
    props = timelineCompositionProps(input, plan, { assets, audioMix, textFaces: null });
  const server = await startBundleServer(
      path.join(root, "workers/render-worker/dist/bundle"),
      work,
      [...assets, { name: audioMix }],
    ),
    encoder = profileEncoder(input),
    output = at("output.mp4");
  let browser;
  try {
    browser = await openBrowser("chrome", {
      browserExecutable: chrome(),
      chromeMode: "chrome-for-testing",
      chromiumOptions: { enableMultiProcessOnLinux: true },
      logLevel: "error",
    });
    const shared = { serveUrl: server.serveUrl, inputProps: props, puppeteerInstance: browser },
      composition = await selectComposition({ id: "TimelineV1", ...shared });
    await renderMedia({
      ...shared,
      composition,
      outputLocation: output,
      codec: "h264",
      pixelFormat: "yuv420p",
      crf: encoder.crf,
      x264Preset: encoder.preset,
      ffmpegOverride: ({ args }) => exactEncoderTiming(args, plan.timing.frameRate, []),
      concurrency: 2,
      timeoutInMilliseconds: 30_000,
      logLevel: "error",
    });
  } finally {
    await browser?.close({ silent: true });
    await server.close();
  }
  await validateOutput(output, input, signal, true, undefined, undefined);
  return output;
}
/** Which source a frame shows in its middle and in its corners, and how wide the white square is. */
function measure(file) {
  const raw = ffmpeg("-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"),
    size = WIDTH * HEIGHT * 3;
  assert.equal(raw.length % size, 0);
  return Array.from({ length: raw.length / size }, (_, n) => {
    const pixel = (x, y) => [...raw.subarray(n * size + 3 * (y * WIDTH + x)).subarray(0, 3)],
      source = ([r, g, b]) =>
        g > r + 40 && g > b + 40 ? "speaker" : b > r + 40 && b > g + 40 ? "ocean" : "chart";
    const seen = new Set(
      [
        [8, 8],
        [WIDTH - 8, 8],
        [8, HEIGHT - 8],
        [WIDTH - 8, HEIGHT - 8],
        [WIDTH / 2, HEIGHT / 2],
      ].map(([x, y]) => source(pixel(x, y))),
    );
    assert.equal(seen.size, 1, `frame ${n} shows ${[...seen].join(" and ")}`);
    const square = Array.from({ length: WIDTH }, (_, x) => pixel(x, HEIGHT / 2)).filter(
      (p) => Math.min(...p) > 190,
    ).length;
    return { shows: [...seen][0], square };
  });
}

before(
  async () => {
    const encode = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
    ffmpeg(
      ...["-f", "lavfi", "-i", `color=0x10a010:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${SECONDS}`],
      ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:d=${SECONDS}`],
      ...[...encode, "-c:a", "aac", "-ac", "2", at("speaker.mp4")],
    );
    ffmpeg(
      ...["-f", "lavfi", "-i", `color=0x1010c0:s=320x180:r=${FPS}:d=4`, ...encode, at("ocean.mp4")],
    );
    const side = 360 * SQUARE,
      box = `drawbox=x=${(640 - side) / 2}:y=${(360 - side) / 2}:w=${side}:h=${side}:c=white:t=fill`;
    ffmpeg(
      ...["-f", "lavfi", "-i", `color=0x505050:s=640x360:d=1,${box}`],
      ...["-frames:v", "1", at("chart.png")],
    );
    snapshot = await propose();
    const files = { [speaker]: "speaker.mp4", [ocean]: "ocean.mp4", [chart]: "chart.png" };
    frames = measure(
      await renderTimeline(
        snapshot,
        snapshot.sources.map((s) => staged(s.id, s.kind, s.durationUs, files[s.id])),
      ),
    );
  },
  { timeout: 300_000 },
);
after(() => rmSync(work, { recursive: true, force: true }));

const overlay = () => {
  const { trackId } = snapshot.brollV1;
  return snapshot.tracks.find((track) => track.id === trackId);
};
/** The frames of a clip, by the rule that a frame shows what is there when it starts. */
const spans = () =>
  overlay().clips.map((clip) => {
    const from = Number(clip.timelineStartUs),
      to = from + Number(clip.outPoint) - Number(clip.inPoint),
      frame = (at) => Math.ceil((at * FPS) / 1e6 - 1e-6);
    return { clip, from: frame(from), to: frame(to) };
  });

test("AC1: every frame of the hook shows the speaker, and B-roll is on the overlay track only", (t) => {
  assert.equal(overlay().kind, "overlay");
  assert.deepEqual(
    snapshot.tracks.filter((track) =>
      track.clips.some((clip) => [ocean, chart].includes(clip.sourceId)),
    ),
    [overlay()],
  );
  assert.equal(frames.length, SECONDS * FPS);
  const hook = frames.slice(0, 3 * FPS);
  assert.ok(hook.every(({ shows }) => shows === "speaker"));
  const first = frames.findIndex(({ shows }) => shows !== "speaker");
  t.diagnostic(
    `${hook.length} hook frames without B-roll; the first B-roll frame is ${first}, at ${first / FPS} s`,
  );
  assert.ok(first >= (Number(snapshot.brollV1.hookEndUs) * FPS) / 1e6);
});

test("the finished video shows each clip exactly where the timeline has it, full frame", (t) => {
  const expected = Array(frames.length).fill("speaker");
  for (const { clip, from, to } of spans()) {
    const shows = clip.sourceId === ocean ? "ocean" : "chart";
    expected.fill(shows, from, to);
    t.diagnostic(`${shows}: frames ${from} to ${to - 1}`);
    assert.ok(to - from >= 2 * FPS && to - from <= 4 * FPS);
  }
  assert.deepEqual(new Set(expected), new Set(["speaker", "ocean", "chart"]));
  assert.deepEqual(
    frames.map(({ shows }) => shows),
    expected,
  );
});

test("a still picture moves slowly: it only grows, by the 12 % of its zoom", (t) => {
  const { from, to } = spans().find(({ clip }) => clip.sourceId === chart),
    widths = frames.slice(from, to).map(({ square }) => square),
    full = HEIGHT * SQUARE;
  t.diagnostic(`square: ${widths[0]} px in the first frame, ${widths.at(-1)} px in the last`);
  assert.ok(Math.abs(widths[0] - full) <= 1);
  assert.ok(Math.abs(widths.at(-1) - full * 1.12) <= 1.5);
  // A row of pixels at the edge can round either way.
  for (const [n, width] of widths.slice(1).entries()) assert.ok(width >= widths[n] - 1);
  const middle = widths[Math.floor(widths.length / 2)];
  assert.ok(Math.abs(middle - full * 1.06) <= 1.5);
});
