/** US-403: every built-in transition, as the viewer sees and hears it. The tool proposes them in the
 * real executor, and the composition, the soundtrack and the encoder settings of the render worker
 * make a real MP4 in Chrome. The same clips are rendered with plain cuts too, and each frame of a
 * transition is compared with what its two pictures have to give. Nothing here needs a service.
 *
 * The parts of the sources that no clip uses are green and have a tone of their own, so a transition
 * that reads past the edge of a clip shows up in both.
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
  timelineVersion,
} from "../../packages/domain/dist/index.js";
import {
  ToolExecutor,
  ToolRegistry,
  registerComponentTools,
} from "../../packages/tool-sdk/dist/index.js";
import { MemoryAudit } from "../../packages/tool-sdk/dist/test-support.js";

const root = path.resolve(import.meta.dirname, "../.."),
  render = createRequire(path.join(root, "workers/render-worker/package.json")),
  inWorker = (file) => render(`./dist/${file}.js`);
const { builtinComponents } = render("@editagent/components");
const { mapTimeline, timelineCompositionProps } = render("@editagent/composition");
const { openBrowser, renderMedia, selectComposition } = render("@remotion/renderer");
const { parseRenderInput } = inWorker("infrastructure/contract");
const { verifyStaged } = inWorker("infrastructure/verified-assets");
const { stagedAudioSources } = inWorker("infrastructure/audio-contract");
const { renderAudioMix } = inWorker("infrastructure/audio-mix");
const { startBundleServer } = inWorker("infrastructure/local-bundle-server");
const { exactEncoderTiming } = inWorker("infrastructure/encoder-timing");
const { validateOutput } = inWorker("infrastructure/probe-output");
const { profileEncoder } = inWorker("application/render-profile");
const { renderEngine } = inWorker("application/strategy-selection");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const id = (n) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [owner, project, timelineId, track, red, blue] = [1, 2, 3, 4, 5, 6].map(id);
const signal = new globalThis.AbortController().signal;
const FPS = 25,
  RATE = 48_000,
  [WIDTH, HEIGHT] = [320, 180],
  SIZE = WIDTH * HEIGHT * 3,
  CLIP = 2 * FPS;
/** One transition on each cut. The slide has the longest duration that clips of two seconds allow. */
const TRANSITIONS = [
  { name: "crossfade", durationUs: "500000", sound: "crossfade", props: {} },
  { name: "dip", durationUs: "500000", sound: "dip", props: { color: "black" } },
  { name: "slide", durationUs: "1000000", sound: "crossfade", props: { direction: "left" } },
  { name: "zoom-through", durationUs: "500000", sound: "crossfade", props: {} },
  { name: "dip", durationUs: "500000", sound: "dip", props: { color: "white" } },
];
const FRAMES = (TRANSITIONS.length + 1) * CLIP;

const work = realpathSync(mkdtempSync(path.join(tmpdir(), "us403-render-")));
const at = (name) => path.join(work, name);
let snapshot, windows, frames, plain, sound;

function ffmpeg(...args) {
  const done = spawnSync(FFMPEG, ["-hide_banner", "-v", "error", "-nostdin", "-y", ...args], {
    maxBuffer: 2 ** 28,
    timeout: 120_000,
  });
  assert.equal(done.status, 0, String(done.stderr));
  return done.stdout;
}
/** Ten seconds. Each clip uses two of every three, from the first second on. In them a white bar
 * moves to the right, so each frame is another picture. */
function source(sourceId, color, hz) {
  const name = `${sourceId}.mp4`,
    used = "lt(mod(t+2\\,3)\\,2)";
  ffmpeg(
    ...["-f", "lavfi", "-i", `color=0x10c010:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=10`],
    ...["-f", "lavfi", "-i", `color=${color}:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=10`],
    ...["-f", "lavfi", "-i", `color=white:s=16x${HEIGHT}:r=${FPS}:d=10`],
    ...["-f", "lavfi", "-i", `aevalsrc=0.25*sin(2*PI*t*if(${used}\\,${hz}\\,3000)):s=${RATE}:d=10`],
    "-filter_complex",
    `[0][1]overlay=enable='${used}'[a];[a][2]overlay=x='40+100*mod(t+2\\,3)':enable='${used}'`,
    ...["-map", "3:a", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-g", "25"],
    ...["-c:a", "flac", "-strict", "-2", "-ac", "2", at(name)],
  );
  const bytes = readFileSync(at(name)),
    sha256 = createHash("sha256").update(bytes).digest("hex"),
    asset = { sourceId, kind: "video", durationUs: "10000000", sha256, byteSize: bytes.length };
  asset.name = `${sha256}.mp4`;
  renameSync(at(name), at(asset.name));
  return asset;
}
const cuts = () =>
  new Timeline(timelineId, project, "0", {
    composition: {
      width: WIDTH,
      height: HEIGHT,
      frameRate: frameRate(BigInt(FPS), 1n),
      durationUs: BigInt((FRAMES * 1e6) / FPS),
    },
    sources: [red, blue].map((source) => ({ id: source, kind: "video", durationUs: "10000000" })),
    tracks: [
      new Track(
        track,
        timelineId,
        "video",
        Array.from({ length: TRANSITIONS.length + 1 }, (_, n) => {
          const start = BigInt(1 + 3 * Math.floor(n / 2)) * 1000000n;
          return new Clip(id(10 + n), track, start, start + 2000000n, {
            sourceId: n % 2 ? blue : red,
            timelineStartUs: BigInt(n) * 2000000n,
          });
        }),
      ),
    ],
  });
/** The timeline after one call of `editing.add-transition` for each cut. */
async function propose() {
  let timeline = cuts();
  const authority = { authorize: async () => undefined, timeline: async () => timeline },
    registry = registerComponentTools(new ToolRegistry(), authority, builtinComponents),
    executor = new ToolExecutor(registry, authority, new MemoryAudit());
  for (const [n, transition] of TRANSITIONS.entries()) {
    const { commands } = await executor.executeWithIdentity(
      id(100 + n),
      {
        ...{ name: "editing.add-transition", version: "1.0.0" },
        ...{ callerId: owner, projectId: project },
        resource: { kind: "timeline", id: timelineId },
        input: { fromClipId: id(10 + n), toClipId: id(11 + n), version: "1.0.0", ...transition },
      },
      "creative",
    );
    timeline = applyCommand(timeline, commands[0]).timeline;
  }
  assert.equal(timelineVersion(timeline), "1.9.0");
  return timeline.toSnapshot();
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
async function renderTimeline(name, timeline, files) {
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
    correlationId: "us-403",
  });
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
    output = at(name);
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
      // Frames in any order and in several tabs, as in the worker.
      concurrency: 2,
      timeoutInMilliseconds: 30_000,
      logLevel: "error",
    });
  } finally {
    await browser?.close({ silent: true });
    await server.close();
  }
  await validateOutput(output, input, signal, true, undefined, undefined);
  const raw = ffmpeg("-i", output, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1");
  assert.equal(raw.length, FRAMES * SIZE);
  return {
    engine: renderEngine(input),
    plan,
    output,
    frames: Array.from({ length: FRAMES }, (_, n) => raw.subarray(n * SIZE, (n + 1) * SIZE)),
  };
}

before(
  async () => {
    const files = [source(red, "0xc01010", 440), source(blue, "0x1010c0", 660)];
    snapshot = await propose();
    const drawn = await renderTimeline("transitions.mp4", snapshot, files);
    // FFmpeg alone draws no transition.
    assert.equal(drawn.engine, "remotion");
    plain = (await renderTimeline("cuts.mp4", cuts().toSnapshot(), files)).frames;
    frames = drawn.frames;
    windows = drawn.plan.transitions;
    const pcm = ffmpeg(
      ...["-i", drawn.output, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"],
    );
    sound = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  },
  { timeout: 300_000 },
);
after(() => rmSync(work, { recursive: true, force: true }));

/** Mean difference of two pictures, in gray levels. */
const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / SIZE;
/** What a transition has to show, from the pictures of the two clips and its progress. */
const picture = (value) =>
  Float32Array.from({ length: SIZE }, (_, i) => {
    const pixel = Math.floor(i / 3);
    return value(pixel % WIDTH, Math.floor(pixel / WIDTH), i % 3);
  });
const smooth = (p) => p * p * (3 - 2 * p);
const sample = (image, x, y, c) => image[(y * WIDTH + x) * 3 + c];
/** A pixel of a picture that is scaled around its middle, or null beside it. */
const scaled = (image, scale, x, y, c) => {
  const from = (at, size) => Math.floor((at + 0.5 - size / 2) / scale + size / 2),
    [sx, sy] = [from(x, WIDTH), from(y, HEIGHT)];
  return sx < 0 || sy < 0 || sx >= WIDTH || sy >= HEIGHT ? null : sample(image, sx, sy, c);
};
const EXPECTED = {
  crossfade: (old, next, p) =>
    picture((x, y, c) => sample(old, x, y, c) * (1 - p) + sample(next, x, y, c) * p),
  dip(old, next, p, { color }) {
    const cover = Math.min(1, (2 * Math.min(p, 1 - p)) / 0.8),
      value = color === "white" ? 255 : 0;
    return picture(
      (x, y, c) => sample(p < 0.5 ? old : next, x, y, c) * (1 - cover) + value * cover,
    );
  },
  slide(old, next, p) {
    const edge = WIDTH - Math.round(WIDTH * smooth(p));
    return picture((x, y, c) =>
      x < edge ? sample(old, x + WIDTH - edge, y, c) : sample(next, x - edge, y, c),
    );
  },
  "zoom-through"(old, next, p) {
    const [behind, above] = [Math.min(1, 4 * (1 - p)), Math.min(1, 1.5 * p)];
    return picture((x, y, c) => {
      const under = scaled(old, 1 + smooth(p), x, y, c) * behind,
        over = scaled(next, 0.5 + smooth(p) / 2, x, y, c);
      return over === null ? under : under * (1 - above) + over * above;
    });
  },
};

test("AC2: the timeline records the type, the length and the sound of every transition", () => {
  assert.deepEqual(
    snapshot.tracks[0].transitions.map(({ component, durationUs, sound }) => ({
      ...{ name: component.name, props: component.props },
      ...{ durationUs, sound },
    })),
    TRANSITIONS.map(({ name, props, durationUs, sound }) => ({ name, props, durationUs, sound })),
  );
});

test("AC1: outside its transitions the video is the one with plain cuts, and no unused part shows", (t) => {
  const inside = new Set(
    windows.flatMap((w) => Array.from({ length: w.durationInFrames }, (_, n) => w.from + n)),
  );
  let worst = 0;
  for (const [n, frame] of frames.entries()) {
    if (!inside.has(n)) worst = Math.max(worst, difference(frame, plain[n]));
    let green = 0;
    for (let i = 0; i < SIZE; i += 3)
      if (frame[i + 1] > frame[i] + 40 && frame[i + 1] > frame[i + 2] + 40) green++;
    assert.equal(green, 0, `frame ${n}`);
  }
  t.diagnostic(
    `${FRAMES - inside.size} frames outside; largest difference ${worst.toFixed(2)} levels`,
  );
  assert.ok(worst < 1.5);
  for (const [n, w] of windows.entries()) {
    const cut = (n + 1) * CLIP;
    assert.ok(w.from > n * CLIP && w.from < cut);
    assert.ok(w.from + w.durationInFrames > cut && w.from + w.durationInFrames < (n + 2) * CLIP);
  }
});

for (const [n, { name, props }] of TRANSITIONS.entries())
  test(`${[name, ...Object.values(props)].join(" ")} mixes the two clips in every one of its frames`, (t) => {
    const { from, durationInFrames } = windows[n],
      cut = (n + 1) * CLIP,
      errors = Array.from({ length: durationInFrames }, (_, i) => {
        const frame = from + i,
          // A clip stands still on the side of the cut where it has no more pictures.
          old = plain[Math.min(frame, cut - 1)],
          next = plain[Math.max(frame, cut)],
          expected = EXPECTED[name](old, next, (i + 0.5) / durationInFrames, props);
        return difference(frames[frame], expected);
      });
    const middle = (durationInFrames - 1) / 2;
    t.diagnostic(
      `frames ${from} to ${from + durationInFrames - 1}; largest difference ` +
        `${Math.max(...errors).toFixed(2)} levels, ${errors[Math.floor(middle)].toFixed(2)} in the middle`,
    );
    assert.ok(Math.max(...errors) < 4, errors.map((e) => e.toFixed(1)).join());
    // The middle is neither of the two clips.
    for (const other of [plain[cut - 1], plain[cut]])
      assert.ok(difference(frames[from + Math.floor(middle)], other) > 20);
  });

const level = (from, to) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += sound[i] ** 2;
  return 10 * Math.log10(sum / (to - from) + 1e-12);
};
/** Level of one tone over a range, in dB. */
const tone = (hz, from, to) => {
  let [real, imaginary] = [0, 0];
  for (let i = from; i < to; i++) {
    const angle = (2 * Math.PI * hz * i) / RATE;
    real += sound[i] * Math.cos(angle);
    imaginary += sound[i] * Math.sin(angle);
  }
  return 10 * Math.log10((2 * (real ** 2 + imaginary ** 2)) / (to - from) ** 2 + 1e-12);
};
/** The largest step between two samples. A click is a step that neither tone has. */
const step = (from, to) => {
  let most = 0;
  for (let i = from + 1; i < to; i++) most = Math.max(most, Math.abs(sound[i] - sound[i - 1]));
  return most;
};
test("the sound goes on through a crossfade and rests in a dip, without a click or an unused part", (t) => {
  // The first clip alone, away from its cut.
  const steady = level(RATE / 2, RATE),
    // The higher tone has the larger steps.
    largest = step(2.5 * RATE, 3 * RATE),
    ms = RATE / 1000;
  assert.ok(steady > -20 && steady < -10, `${steady}`);
  for (const [n, transition] of TRANSITIONS.entries()) {
    const cut = (n + 1) * 2 * RATE,
      half = (Number(transition.durationUs) / 2e6) * RATE,
      quietest = Math.min(
        ...Array.from({ length: 60 }, (_, i) =>
          level(cut + (i - 30) * 10 * ms, cut + (i - 29) * 10 * ms),
        ),
      ),
      jump = step(cut - 2 * half, cut + 2 * half),
      unused = tone(3000, cut - half, cut + half);
    t.diagnostic(
      `${transition.name}, ${transition.sound}: quietest 10 ms ${(quietest - steady).toFixed(1)} dB, ` +
        `largest step ${(jump / largest).toFixed(2)} of a steady tone, unused part ${(unused - steady).toFixed(0)} dB`,
    );
    assert.ok(jump < 1.25 * largest);
    assert.ok(unused < steady - 45);
    if (transition.sound === "crossfade") assert.ok(quietest > steady - 6);
    else {
      assert.ok(level(cut - 2 * ms, cut + 2 * ms) < steady - 30);
      // Half of the way is half of the level, on both sides.
      for (const at of [cut - half / 2, cut + half / 2])
        assert.ok(Math.abs(level(at - 5 * ms, at + 5 * ms) - (steady - 6)) < 1.5);
    }
  }
});
