import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  frameTime,
  instant,
  Job,
  jobId,
  projectId,
  type JobAttempt,
  type JobEnvelope,
} from "@editagent/domain";
import {
  runNextJob,
  type IsolatedHandler,
  type JobSupervisor,
  type RunJobDeps,
} from "@editagent/job-queue";
import { ContactSheetManifestV1Schema, contactSheetKeys } from "@editagent/schemas";
import { frameLabel, planContactSheets, sheetFrames } from "../application/contact-sheet-plan.js";
import type { RenderArtifact, TimelineInput, VerifiedAsset } from "../application/ports.js";
import { ContactSheets, writeContactSheets } from "./contact-sheets.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import type { RenderObjects, RenderObjectType } from "./storage.js";
import { timelineFixture } from "./timeline-mapping.test.js";
import { MAX_STAGED_BYTES } from "./verified-assets.js";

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
  // The room is used, and the omitted cuts are spread over the video.
  assert.ok(thin.frames.length >= 58);
  const kept = [...sides.keys()].sort((a, b) => a - b);
  assert.ok(kept.every((cut, i) => i === 0 || cut - kept[i - 1]! <= 4));
  // One cut too many leaves out one cut, not every other one.
  assert.equal(planContactSheets(input, 199).omittedCutPoints, 1);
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

test("pictures on both sides of a keyframe gap are exact in a render with long groups", () =>
  withWork(async (work) => {
    const render = path.join(work, "gaps.mp4"),
      rate = { numerator: 30000n, denominator: 1001n },
      us = (n: number) => Number(frameTime(BigInt(n), rate));
    numbered(
      900,
      [
        ...["-r", "30000/1001", "-c:v", "libx264", "-bf", "3", "-sc_threshold", "0"],
        ...["-g", "400", "-video_track_timescale", "30000"],
      ],
      render,
    );
    // Keyframes are at 0, 400 and 800: right at a cut, one frame after it, and far from it.
    const cuts = [250, 400, 555, 799, 900],
      input = timeline(
        cuts.map((end, i) => [us(cuts[i - 1] ?? 0), us(end)] as const),
        us(900),
        { numerator: "30000", denominator: "1001" },
      ),
      { manifest, files } = await writeContactSheets(
        render,
        input,
        { jobId: id(77), renderSha256: "b".repeat(64) },
        work,
        AbortSignal.timeout(120000),
      ),
      shown = manifest.sheets.flatMap((sheet, i) => {
        const pixels = gray(files[i]!);
        return sheet.frames.map((f) => numberAt(pixels, sheet.width, f.column * 320, f.row * 216));
      }),
      planned = manifest.sheets.flatMap((sheet) => sheet.frames.map((f) => f.frame));
    assert.deepEqual(shown, planned);
    for (const frame of [249, 250, 399, 400, 554, 555, 798, 799, 899])
      assert.ok(planned.includes(frame), String(frame));
  }));

const ARTIFACT: RenderArtifact = {
  objectKey: `renders/${"a".repeat(64)}/${id(2)}/${id(77)}.mp4`,
  sha256: "b".repeat(64),
  byteSize: 1,
  renderVersion: "a".repeat(64),
  inputSha256: "c".repeat(64),
};
const KEYS = contactSheetKeys(ARTIFACT.objectKey);
/** A real small render in the renderer's workspace, and the sheets with storage in memory. */
async function finished(
  work: string,
  options: { put?: (key: string) => Promise<void> | void; shutdown?: AbortSignal } = {},
) {
  const file = path.join(work, "output.mp4"),
    own = path.join(work, "own"),
    input = timeline(
      [
        [0, 1000000],
        [1000000, 2000000],
      ],
      2000000,
    ),
    stored = new Map<string, RenderObjectType>([[ARTIFACT.objectKey, "video/mp4"]]),
    order: string[] = [];
  numbered(60, ["-c:v", "libx264", "-video_track_timescale", "30"], file);
  const objects: Pick<RenderObjects, "put" | "remove"> = {
    async put(key, _signature, source, signal, type = "video/mp4") {
      await options.put?.(key);
      signal.throwIfAborted();
      stored.set(key, type);
      order.push(key);
      return { sha256: "d".repeat(64), byteSize: (await stat(source)).size };
    },
    async remove(key) {
      stored.delete(key);
    },
  };
  const state = { opened: 0, closed: 0 },
    sheets = new ContactSheets(objects, options.shutdown, async () => {
      state.opened++;
      await mkdir(own, { recursive: true });
      return {
        token: "0",
        work: own,
        close: async () => {
          state.closed++;
          await rm(own, { recursive: true, force: true });
        },
      };
    });
  const keep = (artifact = ARTIFACT) => sheets.keep({ jobId: id(77), input, artifact, file });
  return { file, own, stored, order, state, sheets, keep };
}
const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

test("sheets are made from the renderer's own file, which is moved and never copied", () =>
  withWork(async (work) => {
    let seen: { ino: number; nlink: number } | undefined;
    const r = await finished(work, {
        put: async () => {
          const { ino, nlink } = await stat(path.join(r.own, "render.mp4"));
          seen ??= { ino, nlink };
        },
      }),
      { ino } = await stat(r.file);
    await r.keep();
    assert.equal(await exists(r.file), false);
    await r.sheets.finish(async (job) => job === id(77));
    assert.equal(seen?.ino, ino);
    assert.equal(seen?.nlink, 1);
    assert.deepEqual(r.order, [KEYS.sheet(0), KEYS.manifest]);
    assert.equal(KEYS.sheet(0), ARTIFACT.objectKey.replace(".mp4", "/contact-sheets/001.jpg"));
    assert.equal(r.stored.get(KEYS.sheet(0)), "image/jpeg");
    // The memory of the render is released at once, and a second call has nothing to do.
    assert.equal(await exists(r.own), false);
    await r.sheets.finish(async () => assert.fail("asked again"));
    assert.deepEqual(r.state, { opened: 1, closed: 1 });
  }));

test("a render above the size limit is skipped before anything is done with it", () =>
  withWork(async (work) => {
    const r = await finished(work);
    await r.keep({ ...ARTIFACT, byteSize: MAX_STAGED_BYTES + 1 });
    assert.equal(await exists(r.file), true);
    await r.sheets.finish(async () => assert.fail("nothing is pending"));
    assert.deepEqual(r.order, []);
    assert.equal(r.state.opened, 0);
    await r.keep({ ...ARTIFACT, byteSize: MAX_STAGED_BYTES });
    await r.sheets.finish(async () => true);
    assert.deepEqual(r.order, [KEYS.sheet(0), KEYS.manifest]);
  }));

test("a failed upload or a stopping worker leaves no part of the sheets behind", () =>
  withWork(async (work) => {
    const stopped = new AbortController();
    stopped.abort();
    for (const options of [
      {
        put: (key: string) => {
          if (key === KEYS.manifest) throw new Error("storage");
        },
      },
      { shutdown: stopped.signal },
    ]) {
      const r = await finished(work, options);
      await r.keep();
      await r.sheets.finish(async () => true);
      assert.deepEqual([...r.stored.keys()], [ARTIFACT.objectKey]);
      assert.equal(await exists(r.own), false);
    }
  }));

test("an export without a completed job gets no sheets, and a lost file fails nothing", () =>
  withWork(async (work) => {
    for (const completed of [
      async () => false,
      async () => {
        throw new Error("database");
      },
    ]) {
      const r = await finished(work);
      await r.keep();
      await r.sheets.finish(completed);
      assert.deepEqual(r.order, []);
      assert.deepEqual(r.state, { opened: 1, closed: 1 });
    }
    const r = await finished(work);
    await rm(r.file);
    await r.keep();
    await r.sheets.finish(async () => assert.fail("nothing is pending"));
    assert.deepEqual(r.state, { opened: 1, closed: 1 });
  }));

/** The real job runner with its ledger and queue in memory; the queue delivers until `complete`. */
function runner(supervisor: JobSupervisor) {
  let clock = 1n,
    attempts = 0,
    acknowledged = false,
    row = Job.create(
      jobId(id(77)),
      { kind: "project", projectId: projectId(id(2)) },
      instant(clock),
    );
  const envelope = {
      ...{ schemaVersion: 1, jobId: id(77), queueName: "q", jobType: "render.remotion" },
      ...{ idempotencyKey: "k", payload: {}, timeoutMs: 60000, maxAttempts: 1, attempt: 1 },
      ...{ backoffBaseMs: 1, subject: { kind: "project", id: id(2) } },
    } as const satisfies JobEnvelope,
    ledger = new Map<string, JobAttempt>();
  const deps = {
    supervisor,
    now: () => instant(++clock),
    newAttemptId: () => id(800 + ++attempts),
    jobs: {
      findById: async () => row,
      save: async (job: Job) => void (row = job),
      appendAttempt: async (attempt: JobAttempt) => void ledger.set(attempt.id, attempt),
      recordCompletion: async (job: Job, attempt: JobAttempt) => {
        row = job;
        ledger.set(attempt.id, attempt);
      },
      listAttempts: async () => [...ledger.values()],
      saveDeadLetter: async () => undefined,
    },
    queue: {
      reserve: async () =>
        acknowledged ? null : { receipt: { jobId: id(77), queueName: "q", token: "t" }, envelope },
      complete: async () => void (acknowledged = true),
      fail: async () => void (acknowledged = true),
      release: async () => undefined,
      isCancelRequested: async () => false,
      whenLockLost: () => undefined,
      ownsReservation: async () => true,
    },
  } as unknown as RunJobDeps;
  return {
    next: () => runNextJob(deps, "q", {} as IsolatedHandler),
    status: () => row.status,
    redeliver: () => void (acknowledged = false),
  };
}

test("the job is committed before its sheets, so a worker that dies there cannot fail the export", () =>
  withWork(async (work) => {
    const statuses: string[] = [],
      r = await finished(work, { put: () => void statuses.push(job.status()) });
    let renders = 0;
    // The only attempt of this job, so any further one would mark it Failed.
    const job = runner({
      run: async () => {
        renders++;
        await r.keep();
        statuses.push(job.status());
      },
    });
    await job.next();
    assert.equal(job.status(), "Completed");
    assert.deepEqual(r.order, []);
    // The worker dies here. Even if the queue delivers the job again, it stays Completed.
    job.redeliver();
    await job.next();
    assert.deepEqual([job.status(), renders], ["Completed", 1]);
    // The same render in a worker that lives on.
    await r.sheets.finish(async () => job.status() === "Completed");
    assert.deepEqual(statuses, ["Running", "Completed", "Completed"]);
    assert.deepEqual(r.order, [KEYS.sheet(0), KEYS.manifest]);
  }));
