import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { DEMO_FIXTURES } from "./fixtures";
import type { DemoStorage } from "./runtime";
import { createDemoWorkspace, type DemoWorkspace } from "./workspace";

const STEP = 1;

function workspace(
  scenarioId = "podcast-en",
  options: Parameters<typeof createDemoWorkspace>[1] = {},
) {
  const created = createDemoWorkspace(scenarioId, { stepMs: STEP, ...options });
  assert.ok(created, scenarioId);
  return created;
}

function memoryStorage(): DemoStorage & { keys(): string[] } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    keys: () => [...values.keys()],
  };
}

const podcast = DEMO_FIXTURES[0]!;
const projectId = podcast.project.id;
const mediaKey = `editagent-demo:${podcast.scenarioId}:${podcast.provenance.fixtureVersion}:media-library`;
const originalId = podcast.media[0]!.library.id;
const sampleId = `${originalId}_sample`;
const added = { kind: "success", data: { id: sampleId, status: "added" } };
const alreadyPresent = { kind: "success", data: { id: sampleId, status: "already-present" } };

function mediaWorkspaces(t: TestContext) {
  const storage = memoryStorage();
  const read = t.mock.method(storage, "getItem");
  const write = t.mock.method(storage, "setItem");
  const pending: string[] = [];
  const tails = new Map<string, Promise<unknown>>();
  const locks = {
    request<T>(name: string, { mode }: LockOptions, callback: () => T): Promise<Awaited<T>> {
      assert.equal(mode, "exclusive");
      pending.push(name);
      const result = (tails.get(name) ?? Promise.resolve()).then(() => {
        pending.splice(pending.indexOf(name), 1);
        return callback();
      });
      tails.set(
        name,
        result.catch(() => undefined),
      );
      return Promise.resolve(result);
    },
  };
  const open = (mediaLocks: typeof locks | null = locks) => {
    const instance = workspace(podcast.scenarioId, { mediaLocks, storage });
    t.after(() => instance.dispose());
    return { port: instance.demoMedia!, media: instance.media };
  };
  const hold = async () => {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = locks.request(mediaKey, { mode: "exclusive" }, () => {
      enter();
      return gate;
    });
    await entered;
    t.after(release);
    return async () => {
      release();
      await holder;
    };
  };
  const list = async ({ media }: ReturnType<typeof open>) => {
    const result = await media.listMedia(projectId);
    assert.ok(result.ok);
    return result.data.map(({ id }) => id);
  };
  return { open, hold, list, pending, read, storage, write };
}

test("a previously open demo workspace refreshes an already-present sample without a second write", async (t) => {
  const { open, list, storage, write } = mediaWorkspaces(t);
  const first = open();
  const second = open();
  assert.deepEqual(await first.port.addSample(projectId), added);
  const bytes = storage.getItem(mediaKey);
  assert.ok(bytes);
  assert.deepEqual(await list(second), [originalId]);
  assert.deepEqual(await second.port.addSample(projectId), alreadyPresent);
  assert.equal(storage.getItem(mediaKey), bytes);
  assert.equal(write.mock.callCount(), 1);
  assert.deepEqual(await list(second), [originalId, sampleId]);
});

test("two demo additions queue on the full media key before reading and only one persists", async (t) => {
  const { open, hold, pending, read, write } = mediaWorkspaces(t);
  const first = open();
  const second = open();
  const release = await hold();
  const readsBefore = read.mock.callCount();
  const a = first.port.addSample(projectId);
  const b = second.port.addSample(projectId);
  await until(async () => pending.length === 2);
  assert.deepEqual(pending, [mediaKey, mediaKey]);
  assert.equal(read.mock.callCount(), readsBefore);
  assert.equal(write.mock.callCount(), 0);
  await release();
  const outcomes = await Promise.all([a, b]);
  assert.equal(outcomes.filter((result) => result.kind === "success").length, 2);
  assert.deepEqual(
    outcomes.flatMap((result) => (result.kind === "success" ? [result.data.status] : [])).sort(),
    ["added", "already-present"],
  );
  assert.equal(write.mock.callCount(), 1);
});

test("a demo workspace that still displays a removed sample restores it exactly once", async (t) => {
  const { open, list, storage, write } = mediaWorkspaces(t);
  storage.setItem(mediaKey, '{"added":true,"removed":[]}');
  const first = open();
  const stale = open();
  assert.equal((await first.port.removeSample(projectId, sampleId)).kind, "success");
  assert.deepEqual(await list(stale), [originalId, sampleId]);
  assert.deepEqual(await stale.port.addSample(projectId), added);
  assert.equal(write.mock.callCount(), 3);
  assert.deepEqual(await list(open()), [originalId, sampleId]);
});

test("a competing demo removal and addition preserve both edits", async (t) => {
  const { open, hold, list, pending, storage, write } = mediaWorkspaces(t);
  const first = open();
  const second = open();
  const release = await hold();
  const remove = first.port.removeSample(projectId, originalId);
  const add = second.port.addSample(projectId);
  await until(async () => pending.length === 2);
  assert.deepEqual(pending, [mediaKey, mediaKey]);
  assert.equal(write.mock.callCount(), 0);
  await release();
  assert.equal((await remove).kind, "success");
  assert.deepEqual(await add, added);
  assert.deepEqual(JSON.parse(storage.getItem(mediaKey)!), { added: true, removed: [originalId] });
  assert.deepEqual(await list(open()), [sampleId]);
});

test("demo media mutations fail without a lock or a successful write", async (t) => {
  const { open, list, storage, write } = mediaWorkspaces(t);
  const noLocks = open(null);
  assert.equal((await noLocks.port.addSample(projectId)).kind, "error");
  assert.equal((await noLocks.port.removeSample(projectId, originalId)).kind, "error");
  assert.equal(write.mock.callCount(), 0);

  write.mock.mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  });
  const failed = open();
  assert.equal((await failed.port.addSample(projectId)).kind, "error");
  assert.equal((await failed.port.removeSample(projectId, originalId)).kind, "error");
  assert.equal(storage.getItem(mediaKey), null);
  assert.deepEqual(await list(failed), [originalId]);
});

test("demo mutations leave an invalid saved selection untouched", async (t) => {
  const { open, storage, write } = mediaWorkspaces(t);
  const invalid = '{"added":true,"removed":[42]}';
  storage.setItem(mediaKey, invalid);
  const first = open();
  assert.equal((await first.port.addSample(projectId)).kind, "error");
  assert.equal((await first.port.removeSample(projectId, originalId)).kind, "error");
  assert.equal(storage.getItem(mediaKey), invalid);
  assert.equal(write.mock.callCount(), 1);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => Promise<boolean>, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return;
    await sleep(2);
  }
  assert.fail("condition not reached");
}

/** Collects every string value in a fixture, with its path. */
function strings(value: unknown, at = "$"): [string, string][] {
  if (typeof value === "string") return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => strings(item, `${at}[${index}]`));
  if (typeof value === "object" && value !== null)
    return Object.entries(value).flatMap(([key, item]) => strings(item, `${at}.${key}`));
  return [];
}

test("fixtures are synthetic: demo_ identities, provenance, no URLs, credentials or media", () => {
  assert.deepEqual(
    DEMO_FIXTURES.map((fixture) => fixture.scenarioId),
    ["podcast-en", "lesson-ar", "mixed-language", "failures"],
  );
  for (const fixture of DEMO_FIXTURES) {
    assert.equal(fixture.provenance.kind, "synthetic-fixture");
    assert.equal(fixture.provenance.simulated, true);
    assert.equal(fixture.provenance.fixtureId, fixture.scenarioId);
    assert.ok(fixture.provenance.license.length > 0);
    assert.ok(fixture.provenance.note.length > 0);
    for (const [at, value] of strings(fixture)) {
      if (
        /(?:^|\.)(?:id|[a-zA-Z]+Id|stateSha256|sourceSha256|documentSha256)$/.test(at) &&
        !/\.(?:scenarioId|fixtureId)$/.test(at)
      )
        assert.match(value, /^demo_[a-z0-9_]+$/, `${fixture.scenarioId} ${at}`);
      assert.doesNotMatch(
        value,
        /:\/\/|^\/\/|www\.|data:|blob:/i,
        `${fixture.scenarioId} ${at} URL`,
      );
      assert.doesNotMatch(
        value,
        /cookie|bearer|password|secret|token|x-amz|signature=|editagent_access|csrf/i,
        `${fixture.scenarioId} ${at} credential`,
      );
    }
    for (const item of fixture.media) {
      assert.deepEqual(item.library.previews, { proxy: false, poster: false, sprite: false });
    }
    for (const caption of fixture.timeline.timeline.captionsV1 ?? []) {
      assert.equal(caption.evidence.kind, "human-timed");
      for (const block of caption.blocks)
        for (const line of block.lines)
          for (const word of line) assert.equal(word.confidence, null);
    }
  }
});

test("scenario titles are English; native-script names carry their own lang and dir", () => {
  const arabic = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  for (const fixture of DEMO_FIXTURES) {
    assert.doesNotMatch(fixture.title, arabic, `${fixture.scenarioId} title is English`);
    if (fixture.nativeTitle === null) continue;
    assert.ok(fixture.nativeTitle.text.length > 0);
    assert.ok(fixture.nativeTitle.lang.length > 0);
    assert.ok(["ltr", "rtl"].includes(fixture.nativeTitle.dir));
  }
  const lesson = DEMO_FIXTURES.find((fixture) => fixture.scenarioId === "lesson-ar");
  assert.deepEqual(lesson?.nativeTitle, { text: "درس قصير", lang: "ar", dir: "rtl" });
});

test("demo sources import only contracts and demo modules, never presentation", () => {
  const root = path.resolve(__dirname, "../../../src/infrastructure/demo");
  const files = [
    ...readdirSync(root).map((name) => path.join(root, name)),
    ...readdirSync(path.join(root, "fixtures")).map((name) => path.join(root, "fixtures", name)),
  ].filter((file) => /\.ts$/.test(file) && !file.endsWith(".test.ts"));
  assert.ok(files.length >= 10);
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/from "([^"]+)"/g)) {
      const specifier = match[1]!;
      assert.ok(
        /^\.\.?\//.test(specifier) &&
          !/presentation|composition|app\/|generated\/client/.test(specifier),
        `${path.basename(file)} imports ${specifier}`,
      );
    }
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|EventSource|WebSocket/, file);
  }
});

test("demo bundle is labelled demo and creates only demo_ identifiers", async () => {
  const demo = workspace();
  try {
    assert.equal(demo.mode.kind, "demo");
    assert.equal(demo.mode.label, "Demo data — simulated operations");
    const created = await demo.projects.createProject("My sample");
    assert.ok(created.ok);
    assert.match(created.data.id, /^demo_project_\d+$/);
    const projects = await demo.projects.listProjects();
    assert.ok(projects.ok);
    for (const project of projects.data) assert.match(project.id, /^demo_/);
    const timeline = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      new AbortController().signal,
    );
    assert.ok(timeline.ok);
    const job = await demo.exports.startRender("demo_project_podcast_en", {
      timelineId: "demo_timeline_podcast_en",
      stateSha256: timeline.data.stateSha256,
      requestId: "request-1",
    });
    assert.equal(job.kind, "success");
    if (job.kind === "success") assert.match(job.data.jobId, /^demo_job_\d+$/);
    const run = await demo.agent.startFromPrompt("demo_project_podcast_en", {
      prompt: "Make a 45-second Reel",
      timelineId: "demo_timeline_podcast_en",
      stateSha256: timeline.data.stateSha256,
    });
    assert.equal(run.kind, "success");
    if (run.kind === "success") {
      assert.match(run.data.runId, /^demo_run_\d+$/);
      assert.equal(run.data.provenance.kind, "synthetic-fixture");
    }
  } finally {
    demo.dispose();
  }
});

test("identifiers are deterministic per workspace", async () => {
  const ids = async () => {
    const demo = workspace();
    try {
      const first = await demo.projects.createProject("A");
      const second = await demo.projects.createProject("B");
      assert.ok(first.ok && second.ok);
      return [first.data.id, second.data.id];
    } finally {
      demo.dispose();
    }
  };
  assert.deepEqual(await ids(), await ids());
});

test("aborting a call resolves cancelled and leaves no timer", async () => {
  const demo = workspace("podcast-en", { stepMs: 1000 });
  try {
    const controller = new AbortController();
    const pending = demo.analysis.readOverview(
      "demo_project_podcast_en",
      "demo_media_podcast_en_1",
      {
        signal: controller.signal,
      },
    );
    assert.equal(demo.runtime.pendingTimers, 1);
    controller.abort();
    assert.deepEqual(await pending, { kind: "cancelled" });
    assert.equal(demo.runtime.pendingTimers, 0);
    const already = await demo.history.listRuns("demo_project_podcast_en", {
      signal: controller.signal,
    });
    assert.deepEqual(already, { kind: "cancelled" });
    const editor = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      controller.signal,
    );
    assert.deepEqual(editor, { ok: false, status: 0, message: "The request was cancelled." });
    await assert.rejects(
      demo.jobs.snapshot("demo_project_podcast_en", "demo_media_podcast_en_1", controller.signal),
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  } finally {
    demo.dispose();
  }
});

test("dispose stops pending calls, running jobs and runs, and clears every timer", async () => {
  const demo = workspace("podcast-en", { stepMs: 1000 });
  const pending = demo.projects.listProjects();
  const listener = { event: () => undefined, reconcile: () => undefined };
  const unsubscribe = demo.jobEvents.subscribe("demo_project_podcast_en", listener);
  assert.ok(demo.runtime.pendingTimers > 0);
  demo.dispose();
  assert.equal(demo.runtime.disposed, true);
  assert.equal(demo.runtime.pendingTimers, 0);
  assert.deepEqual(await pending, { ok: false, status: 0, message: "The request was cancelled." });
  assert.deepEqual(await demo.assets.list("demo_project_podcast_en", "font"), {
    kind: "cancelled",
  });
  assert.equal((demo.jobEvents as unknown as { listenerCount: number }).listenerCount, 0);
  unsubscribe();
  demo.dispose();
  assert.equal(demo.runtime.pendingTimers, 0);
});

test("dispose while a render and an agent run are in progress leaves no timer", async () => {
  const demo = workspace();
  const timeline = await demo.editor.read(
    "demo_project_podcast_en",
    "demo_timeline_podcast_en",
    new AbortController().signal,
  );
  assert.ok(timeline.ok);
  await demo.exports.startRender("demo_project_podcast_en", {
    timelineId: "demo_timeline_podcast_en",
    stateSha256: timeline.data.stateSha256,
    requestId: "r",
  });
  await demo.agent.startFromPrompt("demo_project_podcast_en", {
    prompt: "Make a 45-second Reel",
    timelineId: "demo_timeline_podcast_en",
    stateSha256: timeline.data.stateSha256,
  });
  assert.ok(demo.runtime.pendingTimers >= 2);
  demo.dispose();
  assert.equal(demo.runtime.pendingTimers, 0);
});

async function renderToEnd(demo: DemoWorkspace, project: string, timelineId: string) {
  const timeline = await demo.editor.read(project, timelineId, new AbortController().signal);
  assert.ok(timeline.ok);
  const started = await demo.exports.startRender(project, {
    timelineId,
    stateSha256: timeline.data.stateSha256,
    requestId: "render-1",
  });
  assert.equal(started.kind, "success");
  if (started.kind !== "success") throw new Error("unreachable");
  assert.equal(started.data.status, "Queued");
  let final: string = started.data.status;
  await until(async () => {
    const read = await demo.exports.readRender(project, started.data.jobId);
    if (read.kind !== "success") return false;
    final = read.data.status;
    return ["Completed", "Failed", "Cancelled"].includes(final);
  });
  return { jobId: started.data.jobId, final };
}

test("simulated render state is published only to the owning project's job stream", async () => {
  const demo = workspace();
  const events: { status: string; sequence: number }[] = [];
  let foreign = 0;
  const own = demo.jobEvents.subscribe("demo_project_podcast_en", {
    reconcile() {},
    event(event) {
      if (event.kind === "state") events.push({ status: event.status, sequence: event.sequence });
    },
  });
  const other = demo.jobEvents.subscribe("demo_project_failures", {
    reconcile() {},
    event() {
      foreign++;
    },
  });
  try {
    await renderToEnd(demo, "demo_project_podcast_en", "demo_timeline_podcast_en");
    assert.deepEqual(
      events.map(({ status }) => status),
      ["Queued", "Running", "Completed"],
    );
    assert.deepEqual(
      events.map(({ sequence }) => sequence),
      [1, 2, 3],
    );
    assert.equal(foreign, 0);
  } finally {
    own();
    other();
    demo.dispose();
  }
});

test("render success scenario ends in a labelled sample, never a user render", async () => {
  const demo = workspace();
  try {
    const { jobId, final } = await renderToEnd(
      demo,
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
    );
    assert.equal(final, "Completed");
    const result = await demo.exports.readResult("demo_project_podcast_en", jobId);
    assert.equal(result.kind, "success");
    if (result.kind === "success") {
      assert.equal(result.data.kind, "demo-sample");
      if (result.data.kind === "demo-sample") {
        assert.equal(result.data.sampleUrl, null);
        assert.match(result.data.label, /not a render of your media/);
      }
    }
    const download = await demo.editor.download(
      "demo_project_podcast_en",
      jobId,
      new AbortController().signal,
    );
    assert.equal(download.ok, false);
    const history = await demo.history.listRenders("demo_project_podcast_en");
    assert.equal(history.kind, "success");
    if (history.kind === "success") assert.equal(history.data[0]?.status, "Completed");
  } finally {
    demo.dispose();
  }
});

test("scripted failure scenario fails the render, plan, analysis retry and edit", async () => {
  const demo = workspace("failures");
  try {
    const { final } = await renderToEnd(demo, "demo_project_failures", "demo_timeline_failures");
    assert.equal(final, "Failed");
    const retry = await demo.analysis.requestRetry(
      "demo_project_failures",
      "demo_media_failures_1",
    );
    assert.equal(retry.kind, "error");
    const overview = await demo.analysis.readOverview(
      "demo_project_failures",
      "demo_media_failures_1",
    );
    assert.equal(overview.kind, "success");
    if (overview.kind === "success") assert.equal(overview.data.transcript.status, "failed");
    const edit = await demo.editor.edit(
      "demo_project_failures",
      "demo_timeline_failures",
      "trim",
      {},
      new AbortController().signal,
    );
    assert.deepEqual(edit.ok ? null : edit.status, 409);
    const settings = await demo.projectSettings.update("demo_project_failures", {
      targetPlatform: "tiktok",
    });
    assert.equal(settings.kind, "forbidden");
    const media = await demo.media.listMedia("demo_project_failures");
    assert.ok(media.ok);
    assert.ok(media.data.some((item) => item.validationStatus === "rejected"));
    const timeline = await demo.editor.read(
      "demo_project_failures",
      "demo_timeline_failures",
      new AbortController().signal,
    );
    assert.ok(timeline.ok);
    const run = await demo.agent.startFromPrompt("demo_project_failures", {
      prompt: "Make a 45-second Reel",
      timelineId: "demo_timeline_failures",
      stateSha256: timeline.data.stateSha256,
    });
    assert.equal(run.kind, "success");
    if (run.kind !== "success") return;
    await until(async () => {
      const read = await demo.agent.readRun("demo_project_failures", run.data.runId);
      return read.kind === "success" && read.data.status === "failed";
    });
    const read = await demo.agent.readRun("demo_project_failures", run.data.runId);
    assert.ok(read.kind === "success" && read.data.appliedChanges.length === 0);
    assert.ok(read.kind === "success" && read.data.stopReason);
  } finally {
    demo.dispose();
  }
});

test("cancel scenario: a running render and an agent run cancel cleanly", async () => {
  const demo = workspace("podcast-en", { stepMs: 5 });
  try {
    const timeline = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      new AbortController().signal,
    );
    assert.ok(timeline.ok);
    const job = await demo.exports.startRender("demo_project_podcast_en", {
      timelineId: "demo_timeline_podcast_en",
      stateSha256: timeline.data.stateSha256,
      requestId: "cancel-me",
    });
    assert.equal(job.kind, "success");
    if (job.kind !== "success") return;
    const cancelledJob = await demo.exports.cancelRender("demo_project_podcast_en", job.data.jobId);
    assert.ok(cancelledJob.kind === "success" && cancelledJob.data.status === "Cancelled");
    await sleep(40);
    const after = await demo.exports.readRender("demo_project_podcast_en", job.data.jobId);
    assert.ok(after.kind === "success" && after.data.status === "Cancelled", "stays cancelled");

    const run = await demo.agent.startFromPrompt("demo_project_podcast_en", {
      prompt: "Make a 45-second Reel",
      timelineId: "demo_timeline_podcast_en",
      stateSha256: timeline.data.stateSha256,
    });
    assert.equal(run.kind, "success");
    if (run.kind !== "success") return;
    const cancelledRun = await demo.agent.cancelRun("demo_project_podcast_en", run.data.runId);
    assert.ok(cancelledRun.kind === "success" && cancelledRun.data.status === "cancelled");
    await sleep(40);
    const unchanged = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      new AbortController().signal,
    );
    assert.ok(unchanged.ok && unchanged.data.stateSha256 === timeline.data.stateSha256);
  } finally {
    demo.dispose();
    assert.equal(demo.runtime.pendingTimers, 0);
  }
});

test("a completed scripted plan applies only the prepared fixture snapshot", async () => {
  const demo = workspace();
  try {
    const before = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      new AbortController().signal,
    );
    assert.ok(before.ok);
    assert.equal(before.data.timeline.composition.durationUs, "90000000");
    const run = await demo.agent.startFromPrompt("demo_project_podcast_en", {
      prompt: "Make a 45-second Reel",
      timelineId: "demo_timeline_podcast_en",
      stateSha256: before.data.stateSha256,
    });
    assert.equal(run.kind, "success");
    if (run.kind !== "success") return;
    await until(async () => {
      const read = await demo.agent.readRun("demo_project_podcast_en", run.data.runId);
      return read.kind === "success" && read.data.status === "completed";
    });
    const after = await demo.editor.read(
      "demo_project_podcast_en",
      "demo_timeline_podcast_en",
      new AbortController().signal,
    );
    assert.ok(after.ok);
    assert.equal(after.data.timeline.composition.durationUs, "45000000");
    // A stale hash is a conflict, not a silent overwrite.
    const stale = await demo.exports.startRender("demo_project_podcast_en", {
      timelineId: "demo_timeline_podcast_en",
      stateSha256: before.data.stateSha256,
      requestId: "stale",
    });
    assert.equal(stale.kind, "conflict");
  } finally {
    demo.dispose();
  }
});

test("persisted demo state uses the editagent-demo: namespace bound to the fixture version", async () => {
  const storage = memoryStorage();
  storage.setItem("editagent_access", "must-not-be-read");
  const demo = workspace("lesson-ar", { storage });
  try {
    const created = await demo.projects.createProject("درس جديد");
    assert.ok(created.ok);
    const demoKeys = storage.keys().filter((key) => key !== "editagent_access");
    assert.ok(demoKeys.length > 0);
    for (const key of demoKeys) assert.match(key, /^editagent-demo:lesson-ar:2026-12-10\.1:/);
  } finally {
    demo.dispose();
  }
  const reopened = workspace("lesson-ar", { storage });
  try {
    const projects = await reopened.projects.listProjects();
    assert.ok(projects.ok);
    assert.ok(projects.data.some((project) => project.name === "درس جديد"));
  } finally {
    reopened.dispose();
  }
  // Tampered state outside the demo identity space is ignored.
  storage.setItem(
    "editagent-demo:lesson-ar:2026-12-10.1:projects",
    JSON.stringify([{ id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f", name: "x" }]),
  );
  const tampered = workspace("lesson-ar", { storage });
  try {
    const projects = await tampered.projects.listProjects();
    assert.ok(projects.ok);
    for (const project of projects.data) assert.match(project.id, /^demo_/);
  } finally {
    tampered.dispose();
  }
});

test("demo refuses uploads and unknown projects instead of inventing results", async () => {
  const demo = workspace();
  try {
    const upload = await demo.projects.beginUpload("demo_project_podcast_en", {
      filename: "x.mp4",
      mimeType: "video/mp4",
      byteSize: 1,
      sha256: "ab".repeat(32),
    });
    assert.equal(upload.ok, false);
    const foreign = await demo.media.listMedia("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
    assert.deepEqual(foreign.ok ? null : foreign.status, 404);
    const preview = await demo.media.getMediaPreview(
      "demo_project_podcast_en",
      "demo_media_podcast_en_1",
    );
    assert.ok(preview.ok);
    assert.equal(preview.data.proxy.url, null);
    assert.equal(createDemoWorkspace("unknown-scenario"), null);
    const validation = await demo.exports.validateOutput("demo_project_podcast_en", "demo_job_1");
    assert.equal(validation.kind, "unavailable");
  } finally {
    demo.dispose();
  }
});
