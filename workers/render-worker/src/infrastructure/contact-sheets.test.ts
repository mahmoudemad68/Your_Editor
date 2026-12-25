import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { frameTime, type JobEnvelope } from "@editagent/domain";
import type { IsolatedHandler } from "@editagent/job-queue";
import { ContactSheetManifestV1Schema, contactSheetKeys } from "@editagent/schemas";
import { frameLabel, planContactSheets, sheetFrames } from "../application/contact-sheet-plan.js";
import type { RenderArtifact, TimelineInput, VerifiedAsset } from "../application/ports.js";
import { ContactSheetSupervisor, writeContactSheets } from "./contact-sheets.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import type { RenderObjects, RenderObjectType } from "./storage.js";
import { timelineFixture } from "./timeline-mapping.test.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
/** One video track of touching or separate clips, given as [start, end] in microseconds. */
function timeline(
  ranges: readonly (readonly [number, number])[],
  durationUs: number,
  rate = { numerator: "30", denominator: "1" },
): TimelineInput {
  const input = timelineFixture(),
    t = input.props.timeline,
    track = t.tracks[0]!,
    model = track.clips[0]!;
  t.composition = { ...t.composition, frameRate: rate, durationUs: String(durationUs) };
  t.sources[0]!.durationUs = "1800000000";
  track.transitions = [];
  track.clips = ranges.map(([start, end], i) => ({
    ...model,
    id: id(1000 + i),
    timelineStartUs: String(start),
    inPoint: "0",
    outPoint: String(end - start),
  }));
  return input;
}
const cutsOf = (plan: ReturnType<typeof planContactSheets>) =>
  plan.frames.flatMap((f) =>
    f.reasons.flatMap((r) =>
      r.kind === "cut" ? [[f.frame, r.cut, r.side, r.cutUs] as const] : [],
    ),
  );

test("every cut has the frame before and after it; the edges of the video have one", () => {
  const plan = planContactSheets(
    timeline(
      [
        [0, 1000000],
        [1000000, 2000000],
      ],
      2000000,
    ),
  );
  assert.deepEqual(cutsOf(plan), [
    [0, 1, "after", "0"],
    [29, 2, "before", "1000000"],
    [30, 2, "after", "1000000"],
    [59, 3, "before", "2000000"],
  ]);
  assert.equal(plan.totalFrames, 60);
  assert.equal(plan.frames[2]!.timeUs, "1000000");
  // A gap has a cut on both sides.
  assert.deepEqual(
    cutsOf(
      planContactSheets(
        timeline(
          [
            [0, 500000],
            [1500000, 2000000],
          ],
          3000000,
        ),
      ),
    ).map((c) => c[0]),
    [0, 14, 15, 44, 45, 59, 60],
  );
});

test("cuts one frame apart share their frame instead of repeating it", () => {
  const at = (n: number) => Number(frameTime(BigInt(n), { numerator: 30n, denominator: 1n }));
  const plan = planContactSheets(
    timeline(
      [
        [0, at(10)],
        [at(10), at(11)],
        [at(11), at(60)],
      ],
      at(60),
    ),
  );
  assert.deepEqual(
    plan.frames.map((f) => f.frame),
    [0, 9, 10, 11, 59],
  );
  const shared = plan.frames[2]!;
  assert.deepEqual(
    shared.reasons.map((r) => (r.kind === "cut" ? [r.cut, r.side] : r.kind)),
    [
      [2, "after"],
      [3, "before"],
    ],
  );
  assert.deepEqual(frameLabel(shared), ["00:00:00.333", "CUT 2 - 3"]);
});

test("cut positions use the exact composition clock at a fractional rate", () => {
  const rate = { numerator: 30000n, denominator: 1001n };
  // Between two frames: the cut shows at the first frame that is not before it.
  const plan = planContactSheets(
    timeline(
      [
        [0, 600000001],
        [600000001, 1200000000],
      ],
      1200000000,
      {
        numerator: "30000",
        denominator: "1001",
      },
    ),
  );
  const [before, after] = cutsOf(plan).filter((c) => c[1] === 2);
  assert.equal(after![0] - before![0], 1);
  assert.ok(frameTime(BigInt(before![0]), rate) < 600000001n);
  assert.ok(frameTime(BigInt(after![0]), rate) >= 600000001n);
});

test("components and regular samples are added, and long videos stay bounded", () => {
  const input = timeline([[0, 1800000000]], 1800000000);
  input.props.components = [{ componentId: id(9), type: "solid-v1", props: { color: "#ff0000" } }];
  input.props.timeline.tracks.push({
    ...input.props.timeline.tracks[0]!,
    id: id(50),
    kind: "graphics",
    clips: [
      {
        ...input.props.timeline.tracks[0]!.clips[0]!,
        id: id(51),
        trackId: id(50),
        kind: "graphics",
        sourceId: null,
        componentId: id(9),
        timelineStartUs: "2000000",
        outPoint: "1000000",
      },
    ],
  });
  const plan = planContactSheets(input);
  const component = plan.frames.find((f) => f.reasons.some((r) => r.kind === "component"))!;
  assert.equal(component.frame, 60);
  assert.deepEqual(frameLabel(component), ["00:00:02.000", "COMPONENT 1"]);
  const regular = plan.frames.filter((f) => f.reasons.some((r) => r.kind === "interval"));
  assert.equal(plan.intervalUs, "57000000");
  assert.equal(regular.length, 32);
  assert.deepEqual(
    regular.slice(0, 3).map((f) => f.timeUs),
    ["0", "57000000", "114000000"],
  );
  assert.equal(planContactSheets(timeline([[0, 12000000]], 12000000)).intervalUs, "5000000");
});

test("cut points come first when the frame limit is reached, and the rest is reported", () => {
  const ranges = Array.from({ length: 100 }, (_, i) => [i * 1000000, (i + 1) * 1000000] as const),
    input = timeline(ranges, 100000000);
  const all = planContactSheets(input);
  assert.deepEqual([all.cutPoints, all.omittedCutPoints], [101, 0]);
  assert.equal(new Set(cutsOf(all).map((c) => c[1])).size, 101);
  // Room for the cuts alone leaves out regular samples, never a side of a cut.
  const exact = planContactSheets(input, 200);
  assert.deepEqual([exact.frames.length, exact.omittedCutPoints, exact.intervalUs], [200, 0, null]);
  const thin = planContactSheets(input, 60),
    sides = new Map<number, number>();
  for (const [, cut] of cutsOf(thin)) sides.set(cut, (sides.get(cut) ?? 0) + 1);
  assert.ok(thin.frames.length <= 60);
  assert.equal(thin.omittedCutPoints, 101 - sides.size);
  assert.ok(sides.size >= 25);
  for (const [cut, count] of sides) assert.equal(count, cut === 1 || cut === 101 ? 1 : 2);
});

test("the grid is fixed and filled in playback order", () => {
  const sheets = sheetFrames(Array.from({ length: 14 }, (_, i) => i));
  assert.deepEqual(
    sheets.map((s) => s.length),
    [12, 2],
  );
  assert.deepEqual(sheets[0]![5], { item: 5, column: 1, row: 1 });
  assert.deepEqual(sheets[1]![1], { item: 13, column: 1, row: 0 });
});

/** Pictures that carry their own number as ten bright or dark bars. */
const BARS = 10;
function numbered(count: number, args: readonly string[], file: string) {
  const width = 320,
    height = 180,
    raw = Buffer.alloc(width * height * count);
  for (let n = 0; n < count; n++)
    for (let y = 0; y < height; y++)
      for (let bar = 0; bar < BARS; bar++)
        if ((n >> bar) & 1) {
          const at = (n * height + y) * width + bar * 32;
          raw.fill(235, at, at + 32);
        }
  execFileSync(
    "ffmpeg",
    [
      ...["-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "320x180"],
      ...["-r", "30", "-i", "-", ...args, "-pix_fmt", "yuv420p", file],
    ],
    { input: raw },
  );
}
const gray = (file: string) =>
  execFileSync(
    "ffmpeg",
    ["-loglevel", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { maxBuffer: 1 << 28 },
  );
/** Reads the number at the left top corner of a picture that is `stride` pixels wide. */
function numberAt(pixels: Buffer, stride: number, left: number, top: number) {
  let n = 0;
  for (let bar = 0; bar < BARS; bar++)
    if (pixels[(top + 90) * stride + left + bar * 32 + 16]! > 127) n |= 1 << bar;
  return n;
}
async function withWork(run: (work: string) => Promise<void>) {
  const work = await mkdtemp(path.join(tmpdir(), "contact-sheets-"));
  try {
    await run(work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test("a render of a variable-rate source gives sheets with exactly the planned frames", () =>
  withWork(async (work) => {
    const source = path.join(work, "source.mp4");
    // Frames 40 to 199 lose two of every three pictures, so the source has no constant rate.
    numbered(
      600,
      ["-vf", "select='lt(n,40)+gte(n,200)+not(mod(n,3))'", "-fps_mode", "vfr", "-c:v", "libx264"],
      source,
    );
    const input = timeline(
        [
          [0, 2000000],
          [2000000, 2033333],
          [2033333, 14000000],
        ],
        14000000,
      ),
      clips = input.props.timeline.tracks[0]!.clips;
    clips[1]!.inPoint = "5000000";
    clips[1]!.outPoint = "5033333";
    clips[2]!.inPoint = "6000000";
    clips[2]!.outPoint = "17966667";
    const bytes = await readFile(source);
    const asset: VerifiedAsset = {
      sourceId: input.props.timeline.sources[0]!.id,
      kind: "video",
      durationUs: input.props.timeline.sources[0]!.durationUs,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteSize: bytes.length,
      name: "source.mp4",
    };
    const signal = AbortSignal.timeout(120000);
    await renderFfmpegCut(input, [asset], work, signal, () => undefined);
    const render = path.join(work, "output.mp4"),
      decoded = gray(render),
      shown = (frame: number) => numberAt(decoded, 320, 0, frame * 180);
    assert.equal(decoded.length, 420 * 320 * 180);

    const identity = { jobId: id(77), renderSha256: "b".repeat(64) },
      { manifest, files } = await writeContactSheets(render, input, identity, work, signal);
    ContactSheetManifestV1Schema.parse(manifest);
    assert.equal(manifest.sheets.length, files.length);
    let cells = 0;
    for (const [i, sheet] of manifest.sheets.entries()) {
      const pixels = gray(files[i]!);
      assert.equal(pixels.length, sheet.width * sheet.height);
      assert.equal((await stat(files[i]!)).size, sheet.byteSize);
      for (const f of sheet.frames) {
        cells++;
        assert.equal(
          numberAt(pixels, sheet.width, f.column * 320, f.row * 216),
          shown(f.frame),
          `frame ${f.frame}`,
        );
      }
    }
    assert.equal(cells, planContactSheets(input).frames.length);
    // The pictures around the second cut really come from different parts of the source.
    assert.deepEqual([shown(60), shown(61)], [150, 180]);
    // The same render gives the same bytes, so a retried upload finds its own object.
    const again = await writeContactSheets(render, input, identity, work, signal);
    assert.deepEqual(again.manifest, manifest);
  }));

test("sparse samples in a long render are still exact after a seek", () =>
  withWork(async (work) => {
    const render = path.join(work, "long.mp4"),
      ms = (n: number) => Number(frameTime(BigInt(n), { numerator: 30n, denominator: 1n }));
    numbered(1000, ["-c:v", "libx264", "-bf", "3", "-video_track_timescale", "30"], render);
    const input = timeline(
        [
          [0, ms(333)],
          [ms(333), ms(1000)],
        ],
        ms(1000),
      ),
      { manifest, files } = await writeContactSheets(
        render,
        input,
        { jobId: id(77), renderSha256: "b".repeat(64) },
        work,
        AbortSignal.timeout(120000),
      );
    const frames = manifest.sheets.flatMap((s) => s.frames.map((f) => f.frame));
    assert.deepEqual(frames, [0, 150, 300, 332, 333, 450, 600, 750, 900, 999]);
    const pixels = gray(files[0]!);
    assert.deepEqual(
      manifest.sheets[0]!.frames.map((f) => numberAt(pixels, 1280, f.column * 320, f.row * 216)),
      frames,
    );
  }));

const ARTIFACT: RenderArtifact = {
  objectKey: `renders/${"a".repeat(64)}/${id(2)}/${id(77)}.mp4`,
  sha256: "b".repeat(64),
  byteSize: 1,
  renderVersion: "a".repeat(64),
  inputSha256: "c".repeat(64),
};
/** Runs the supervisor over a real small render with storage in memory. */
async function supervise(
  work: string,
  options: {
    timeoutMs?: number;
    fail?: (key: string) => void;
    signal?: AbortSignal;
    shutdown?: AbortSignal;
  } = {},
) {
  const render = path.join(work, "source.mp4"),
    input = timeline(
      [
        [0, 1000000],
        [1000000, 2000000],
      ],
      2000000,
    ),
    stored = new Map<string, RenderObjectType>([[ARTIFACT.objectKey, "video/mp4"]]),
    order: string[] = [];
  numbered(60, ["-c:v", "libx264", "-video_track_timescale", "30"], render);
  const objects: Pick<RenderObjects, "stage" | "put" | "remove"> = {
    async stage(_key, file) {
      await copyFile(render, file);
    },
    async put(key, _signature, file, signal, type = "video/mp4") {
      options.fail?.(key);
      signal.throwIfAborted();
      stored.set(key, type);
      order.push(key);
      return { sha256: "d".repeat(64), byteSize: (await stat(file)).size };
    },
    async remove(key) {
      stored.delete(key);
    },
  };
  let closed = 0;
  const supervisor = new ContactSheetSupervisor(
    objects,
    async (artifact) => void stored.delete(artifact.objectKey),
    (rendered) => ({ run: async () => rendered(input, ARTIFACT) }),
    options.shutdown,
    async () => ({ token: "0", work, close: async () => void closed++ }),
  );
  const outcome = await supervisor
    .run(
      { jobId: id(77), timeoutMs: options.timeoutMs ?? 300000 } as JobEnvelope,
      {} as IsolatedHandler,
      options.signal ?? new AbortController().signal,
    )
    .then(
      () => null,
      (error: unknown) => error,
    );
  return { outcome, stored, order, closed: () => closed };
}
const KEYS = contactSheetKeys(ARTIFACT.objectKey);

test("sheets are stored beside the render and the manifest is written last", () =>
  withWork(async (work) => {
    const r = await supervise(work);
    assert.equal(r.outcome, null);
    assert.deepEqual(r.order, [KEYS.sheet(0), KEYS.manifest]);
    assert.equal(KEYS.sheet(0), ARTIFACT.objectKey.replace(".mp4", "/contact-sheets/001.jpg"));
    assert.equal(r.stored.get(KEYS.sheet(0)), "image/jpeg");
    assert.equal(r.closed(), 1);
  }));

test("a failed upload, a stopping worker or too little job time never costs the export", () =>
  withWork(async (work) => {
    const stopped = new AbortController();
    stopped.abort();
    for (const options of [
      {
        fail: (key: string) => {
          if (key === KEYS.manifest) throw new Error("storage");
        },
      },
      { shutdown: stopped.signal },
      { timeoutMs: 5000 },
    ]) {
      const r = await supervise(work, options);
      assert.equal(r.outcome, null);
      // Sheets without a manifest are taken back.
      assert.deepEqual([...r.stored.keys()], [ARTIFACT.objectKey]);
    }
  }));

test("a cancelled job withdraws its sheets together with the render", () =>
  withWork(async (work) => {
    const cancel = new AbortController(),
      reason = new Error("cancelled");
    const r = await supervise(work, {
      signal: cancel.signal,
      fail: (key) => {
        if (key === KEYS.manifest) cancel.abort(reason);
      },
    });
    assert.equal(r.outcome, reason);
    assert.equal(r.stored.size, 0);
  }));
