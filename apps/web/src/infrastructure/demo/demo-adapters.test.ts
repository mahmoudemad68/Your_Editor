import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { IDBDatabase, IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { test, type TestContext } from "node:test";
import { DEMO_FIXTURES } from "./fixtures";
import type { DemoStorage } from "./runtime";
import { createDemoWorkspace, type DemoWorkspace } from "./workspace";

const STEP = 1;

function workspace(
  scenarioId = "podcast-en",
  options: Parameters<typeof createDemoWorkspace>[1] = {},
) {
  const created = createDemoWorkspace(scenarioId, {
    stepMs: STEP,
    mediaIndexedDB: new IDBFactory(),
    ...options,
  });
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

function idbResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openMediaDatabase(factory: IDBFactory, version = 2): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open("editagent-demo:media-selection", version);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function mediaWorkspaces(t: TestContext) {
  const factory = new IDBFactory();
  const storage = memoryStorage();
  const open = (mediaIndexedDB: IDBFactory | null | undefined = factory) => {
    const instance = workspace(podcast.scenarioId, { mediaIndexedDB, storage });
    t.after(() => instance.dispose());
    return { port: instance.demoMedia!, media: instance.media, ready: instance.mediaReady };
  };
  const list = async ({ media }: ReturnType<typeof open>) => {
    const result = await media.listMedia(projectId);
    assert.ok(result.ok);
    return result.data.map(({ id }) => id);
  };

  async function hold() {
    const db = await openMediaDatabase(factory);
    const transaction = db.transaction("selections", "readwrite");
    t.after(() => db.close());
    const store = transaction.objectStore("selections");
    let held = true;
    const settled = new Promise<void>((resolve) => {
      transaction.oncomplete = () => resolve();
    });
    function keepAlive() {
      if (held) store.get(mediaKey).onsuccess = keepAlive;
    }
    keepAlive();
    t.after(() => {
      held = false;
    });
    return async () => {
      held = false;
      await settled;
      db.close();
    };
  }

  return { factory, open, list, storage, hold };
}

for (const firstTab of ["a", "b"] as const) {
  test(`overlapping additions in order ${firstTab} first commit exactly one write`, async (t) => {
    const { open, hold, list } = mediaWorkspaces(t);
    const tabs = { a: open(), b: open() };
    await Promise.all(Object.values(tabs).map((tab) => tab.ready));
    const loser = tabs[firstTab === "a" ? "b" : "a"];
    const observed: Promise<string[]>[] = [];
    loser.port.subscribe(() => observed.push(list(loser)));
    const release = await hold();
    const write = t.mock.method(IDBObjectStore.prototype, "put");
    const transactions = t.mock.method(IDBDatabase.prototype, "transaction");
    const a = tabs[firstTab].port.addSample(projectId);
    await until(async () => transactions.mock.callCount() === 1);
    const b = loser.port.addSample(projectId);
    await until(async () => transactions.mock.callCount() === 2);
    const connections = transactions.mock.calls.map(({ this: db }) => db);
    assert.notEqual(connections[0], connections[1]);
    assert.equal(write.mock.callCount(), 0);
    await release();
    assert.deepEqual(await Promise.all([a, b]), [added, alreadyPresent]);
    assert.equal(write.mock.callCount(), 1);
    assert.deepEqual(await Promise.all(observed), [[originalId, sampleId]]);
    assert.deepEqual(await list(open()), [originalId, sampleId]);
  });
}

for (const order of ["a first", "b first", "reset first"] as const) {
  test(`a queued losing removal reconciles subscribers with the committed selection (${order})`, async (t) => {
    const { open, hold, list } = mediaWorkspaces(t);
    const resetFirst = order === "reset first";
    if (resetFirst) assert.deepEqual(await open().port.addSample(projectId), added);
    const a = open();
    const b = open();
    const source = resetFirst ? sampleId : originalId;
    const [winner, loser] = order === "b first" ? [b, a] : [a, b];
    await Promise.all([a.ready, b.ready]);
    if (resetFirst) assert.deepEqual(await list(loser), [originalId, sampleId]);
    const observed: Promise<string[]>[] = [];
    loser.port.subscribe(() => observed.push(list(loser)));
    const release = await hold();
    const transactions = t.mock.method(IDBDatabase.prototype, "transaction");
    const first = resetFirst
      ? winner.port.resetSelection()
      : winner.port.removeSample(projectId, source);
    await until(async () => transactions.mock.callCount() === 1);
    const second = loser.port.removeSample(projectId, source);
    await until(async () => transactions.mock.callCount() === 2);
    assert.notEqual(transactions.mock.calls[0]!.this, transactions.mock.calls[1]!.this);
    await release();
    assert.equal((await first).kind, "success");
    assert.equal((await second).kind, "not-found");
    const expected = resetFirst ? [originalId] : [];
    assert.deepEqual(await Promise.all(observed), [expected]);
    assert.deepEqual(await list(open()), expected);
  });
}

for (const removeFirst of [true, false]) {
  test(`overlapping removal and addition preserve both effects (remove first ${removeFirst})`, async (t) => {
    const { open, hold, list } = mediaWorkspaces(t);
    const first = open();
    const second = open();
    await Promise.all([first.ready, second.ready]);
    const release = await hold();
    const transactions = t.mock.method(IDBDatabase.prototype, "transaction");
    const remove = () => first.port.removeSample(projectId, originalId);
    const add = () => second.port.addSample(projectId);
    const a = removeFirst ? remove() : add();
    await until(async () => transactions.mock.callCount() === 1);
    const b = removeFirst ? add() : remove();
    await until(async () => transactions.mock.callCount() === 2);
    await release();
    const removed = { kind: "success", data: undefined };
    assert.deepEqual(await Promise.all([a, b]), removeFirst ? [removed, added] : [added, removed]);
    assert.deepEqual(await list(open()), [sampleId]);
  });
}

test("adding from a second connection restores a previously removed sample", async (t) => {
  const { open, list, storage } = mediaWorkspaces(t);
  storage.setItem(mediaKey, '{"added":true,"removed":[]}');
  const a = open();
  const b = open();
  assert.deepEqual(await list(b), [originalId, sampleId]);
  assert.equal((await a.port.removeSample(projectId, sampleId)).kind, "success");
  assert.deepEqual(await b.port.addSample(projectId), added);
  assert.deepEqual(await list(open()), [originalId, sampleId]);
});

for (const resetFirst of [true, false]) {
  test(`reset and add share the same queue (reset first ${resetFirst})`, async (t) => {
    const { open, hold, list, storage } = mediaWorkspaces(t);
    storage.setItem(mediaKey, '{"added":false,"removed":["' + originalId + '"]}');
    const a = open();
    const b = open();
    await Promise.all([a.ready, b.ready]);
    const release = await hold();
    const transactions = t.mock.method(IDBDatabase.prototype, "transaction");
    const reset = () => a.port.resetSelection();
    const add = () => b.port.addSample(projectId);
    const first = resetFirst ? reset() : add();
    await until(async () => transactions.mock.callCount() === 1);
    const second = resetFirst ? add() : reset();
    await until(async () => transactions.mock.callCount() === 2);
    await release();
    assert.equal((await first).kind, "success");
    assert.equal((await second).kind, "success");
    assert.deepEqual(await list(open()), resetFirst ? [originalId, sampleId] : [originalId]);
  });
}

for (const { label, legacy, ids } of [
  {
    label: "valid",
    legacy: JSON.stringify({ added: true, removed: [originalId] }),
    ids: [sampleId],
  },
  { label: "invalid shape", legacy: '{"added":true,"removed":[42]}', ids: [originalId] },
  { label: "malformed JSON", legacy: "{", ids: [originalId] },
  { label: "absent", legacy: null, ids: [originalId] },
]) {
  test(`concurrent first-open retires ${label} legacy media exactly once`, async (t) => {
    const { open, list, storage } = mediaWorkspaces(t);
    if (legacy !== null) storage.setItem(mediaKey, legacy);
    const read = t.mock.method(storage, "getItem");
    const write = t.mock.method(IDBObjectStore.prototype, "put");
    assert.deepEqual(await Promise.all([list(open()), list(open())]), [ids, ids]);
    assert.equal(read.mock.calls.filter(({ arguments: [key] }) => key === mediaKey).length, 1);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(storage.getItem(mediaKey), legacy);
    storage.setItem(mediaKey, '{"added":true,"removed":[]}');
    assert.deepEqual(await list(open()), ids);
    assert.equal(write.mock.callCount(), 1);
  });
}

test("an aborted first migration preserves legacy bytes for the next open", async (t) => {
  const { open, list, storage } = mediaWorkspaces(t);
  const legacy = JSON.stringify({ added: true, removed: [originalId] });
  storage.setItem(mediaKey, legacy);
  const deletePut = t.mock.method(IDBObjectStore.prototype, "put", function (this: IDBObjectStore) {
    this.transaction.abort();
    throw new DOMException("Injected abort", "AbortError");
  });
  await open().ready;
  assert.equal(storage.getItem(mediaKey), legacy);
  deletePut.mock.restore();
  assert.deepEqual(await list(open()), [sampleId]);
});

test("a request success followed by transaction abort fails without exposing an addition", async (t) => {
  const { open, list } = mediaWorkspaces(t);
  const a = open();
  await a.ready;
  const put = IDBObjectStore.prototype.put;
  const write = t.mock.method(
    IDBObjectStore.prototype,
    "put",
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      const request = put.apply(this, args);
      request.onsuccess = () => this.transaction.abort();
      return request;
    },
  );
  assert.equal((await a.port.addSample(projectId)).kind, "error");
  assert.equal(write.mock.callCount(), 1);
  write.mock.restore();
  assert.deepEqual(await list(open()), [originalId]);
});

test("quota failures and unavailable IndexedDB return failure for every media write", async (t) => {
  const { open, list } = mediaWorkspaces(t);
  const a = open();
  await a.ready;
  const write = t.mock.method(IDBObjectStore.prototype, "put", () => {
    throw new DOMException("Injected quota failure", "QuotaExceededError");
  });
  for (const { port } of [a, open(null)]) {
    assert.equal((await port.addSample(projectId)).kind, "error");
    assert.equal((await port.removeSample(projectId, originalId)).kind, "error");
    assert.equal((await port.resetSelection()).kind, "error");
  }
  write.mock.restore();
  assert.deepEqual(await list(open()), [originalId]);
});

test("an upgraded database invalidates the old connection and a blocked open fails promptly", async (t) => {
  const { factory, open } = mediaWorkspaces(t);
  const a = open();
  await a.ready;
  const newer = await openMediaDatabase(factory, 3);
  t.after(() => newer.close());
  assert.equal((await a.port.addSample(projectId)).kind, "error");

  const blocked = new IDBFactory();
  const initial = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = blocked.open("editagent-demo:media-selection", 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  t.after(() => initial.close());
  const facade = { open: (name: string) => blocked.open(name, 2) } as IDBFactory;
  const waiting = open(facade);
  await waiting.ready;
  assert.equal((await waiting.port.addSample(projectId)).kind, "error");
  assert.equal((await waiting.port.removeSample(projectId, originalId)).kind, "error");
});

test("a cross-tab signal only refreshes subscribers after reading the committed selection", async (t) => {
  const { factory, storage, list } = mediaWorkspaces(t);
  const fakeWindow = Object.assign(new EventTarget(), {
    BroadcastChannel,
    document: new EventTarget(),
  });
  const windowProperty = Object.getOwnPropertyDescriptor(globalThis, "window");
  const indexedDBProperty = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  t.after(() => {
    for (const [key, descriptor] of [
      ["window", windowProperty],
      ["indexedDB", indexedDBProperty],
    ] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const a = createDemoWorkspace(podcast.scenarioId, { stepMs: STEP, storage })!;
  const b = createDemoWorkspace(podcast.scenarioId, { stepMs: STEP, storage })!;
  t.after(() => {
    a.dispose();
    b.dispose();
  });
  await Promise.all([a.mediaReady, b.mediaReady]);
  const changes: string[][] = [];
  b.demoMedia!.subscribe(() => {
    void list({ port: b.demoMedia!, media: b.media, ready: b.mediaReady }).then((ids) =>
      changes.push(ids),
    );
  });
  assert.deepEqual(await a.demoMedia!.addSample(projectId), added);
  await until(async () => changes.length === 1);
  assert.deepEqual(changes, [[originalId, sampleId]]);
  assert.equal((await a.demoMedia!.resetSelection()).kind, "success");
  await until(async () => changes.length === 2);
  assert.deepEqual(changes[1], [originalId]);
  const projects: string[][] = [];
  const archive: number[][] = [];
  const run = "demo_run_history_podcast_en_03";
  b.projects.subscribe!(() => {
    void b.projects.listProjects().then((result) => {
      assert.ok(result.ok);
      projects.push(result.data.map(({ name }) => name));
    });
  });
  b.history.subscribeRuns!(() => {
    void b.history.listRuns(projectId).then((result) => {
      assert.equal(result.kind, "success");
      archive.push(result.data.runs.flatMap(({ appliedCount }) => appliedCount ?? []));
    });
  });
  const created = await a.projects.createProject("Visible from the other tab");
  assert.ok(created.ok);
  assert.equal((await a.history.undoRunChange!(projectId, run, "opening")).kind, "success");
  await until(async () => projects.length === 1 && archive.length === 1);
  assert.deepEqual(projects, [[podcast.project.name, created.data.name]]);
  assert.deepEqual(archive, [[2, 0, 0]]);
  assert.equal((await a.demoMedia!.resetSelection()).kind, "success");
  await until(async () => projects.length === 2 && archive.length === 2);
  assert.deepEqual(projects[1], [podcast.project.name]);
  assert.deepEqual(archive[1], [3, 0, 0]);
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
    if (overview.kind === "success") {
      assert.equal(overview.data.transcript.status, "failed");
      assert.equal(overview.data.silence, "unavailable");
    }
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
  const factory = new IDBFactory();
  const reads = new Set<string>();
  const getItem = storage.getItem;
  storage.getItem = (key) => {
    reads.add(key);
    return getItem(key);
  };
  const demo = workspace("lesson-ar", { storage, mediaIndexedDB: factory });
  try {
    const created = await demo.projects.createProject("درس جديد");
    assert.ok(created.ok);
    const db = await openMediaDatabase(factory);
    try {
      const tx = db.transaction(["projects", "metadata"], "readonly");
      const demoKeys = await idbResult(tx.objectStore("projects").getAllKeys());
      assert.deepEqual(demoKeys, ["editagent-demo:lesson-ar:2026-12-10.1:projects"]);
      for (const key of demoKeys)
        assert.match(String(key), /^editagent-demo:lesson-ar:2026-12-10\.1:/);
      assert.ok(!reads.has("editagent_access"));
      assert.deepEqual(storage.keys(), ["editagent_access"]);
    } finally {
      db.close();
    }
  } finally {
    demo.dispose();
  }
  const reopened = workspace("lesson-ar", { storage, mediaIndexedDB: factory });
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

const mixed = DEMO_FIXTURES.find(({ scenarioId }) => scenarioId === "mixed-language")!;
const mixedId = mixed.project.id;
const runId = "demo_run_history_mixed_language_03";
const legacyPrefix = `editagent-demo:mixed-language:${mixed.provenance.fixtureVersion}:`;
const projectKey = `${legacyPrefix}projects`;
const historyKey = `${legacyPrefix}run-history`;
const mixedMediaKey = `${legacyPrefix}media-library`;
const demoStores = ["selections", "projects", "run-history", "metadata"];
const legacyCollision = [
  mixed.project,
  { ...mixed.project, id: "demo_project_1", name: "QA First Create" },
  { ...mixed.project, id: "demo_project_1", name: "QA Second Create" },
];

async function savedProjects(instance: DemoWorkspace) {
  const result = await instance.projects.listProjects();
  assert.ok(result.ok);
  return Object.fromEntries(result.data.map(({ id, name }) => [id, name]));
}

async function undoneChanges(instance: DemoWorkspace) {
  const result = await instance.agent.readRun(mixedId, runId);
  assert.equal(result.kind, "success");
  return result.data.sampleAudit!.changes.filter(({ undone }) => undone).map(({ id }) => id);
}

function demoTabs(t: TestContext, storage = memoryStorage(), factory = new IDBFactory()) {
  function open() {
    const instance = workspace(mixed.scenarioId, { storage, mediaIndexedDB: factory });
    t.after(() => instance.dispose());
    return instance;
  }

  async function snapshot() {
    const db = await openMediaDatabase(factory);
    try {
      const tx = db.transaction(demoStores, "readonly");
      return await Promise.all(
        demoStores.map(async (name) => {
          const store = tx.objectStore(name);
          const [keys, values] = await Promise.all([
            idbResult(store.getAllKeys()),
            idbResult(store.getAll()),
          ]);
          return Object.fromEntries(keys.map((key, index) => [String(key), values[index]]));
        }),
      );
    } finally {
      db.close();
    }
  }

  // A separate connection owns the writer lock until both app transactions have reached IDB.
  async function overlap(actions: (() => Promise<unknown>)[]) {
    const db = await openMediaDatabase(factory);
    let held = true;
    try {
      const lock = db.transaction(demoStores, "readwrite");
      const store = lock.objectStore("metadata");
      function hold() {
        if (held) store.get("workspace-reset").onsuccess = hold;
      }
      hold();
      const transactions = t.mock.method(IDBDatabase.prototype, "transaction");
      try {
        const pending: Promise<unknown>[] = [];
        for (const [index, act] of actions.entries()) {
          pending.push(act());
          await until(async () => transactions.mock.callCount() === index + 1);
        }
        assert.equal(
          new Set(transactions.mock.calls.map(({ this: db }) => db)).size,
          actions.length,
        );
        held = false;
        return await Promise.all(pending);
      } finally {
        transactions.mock.restore();
      }
    } finally {
      held = false;
      db.close();
    }
  }
  return { open, overlap, snapshot, storage, factory };
}

const create = (tab: DemoWorkspace, name: string) => tab.projects.createProject(name);
const rename = (tab: DemoWorkspace, id: string, name: string) =>
  tab.projects.renameProject(id, name);
const remove = (tab: DemoWorkspace, id: string) => tab.projects.deleteProject(id);
const undo = (tab: DemoWorkspace, id: string) => tab.history.undoRunChange!(mixedId, runId, id);
const revert = (tab: DemoWorkspace) => tab.history.revertRun!(mixedId, runId);

for (const reversed of [false, true]) {
  test(`a repeated project rename commits once, reversed=${reversed}`, async (t) => {
    const { open, overlap } = demoTabs(t);
    const a = open();
    const b = open();
    await Promise.all([savedProjects(a), savedProjects(b), a.mediaReady, b.mediaReady]);
    const first = reversed ? b : a;
    const second = reversed ? a : b;
    const puts = t.mock.method(IDBObjectStore.prototype, "put");
    const firstChanged = t.mock.fn();
    const secondChanged = t.mock.fn();
    first.projects.subscribe!(firstChanged);
    second.projects.subscribe!(secondChanged);

    const renamed = { ...mixed.project, name: "Same name" };
    assert.deepEqual(
      await overlap([
        () => rename(first, mixedId, renamed.name),
        () => rename(second, mixedId, `  ${renamed.name}  `),
      ]),
      [
        { ok: true, data: renamed },
        { ok: true, data: renamed, unchanged: true },
      ],
    );
    assert.deepEqual(
      puts.mock.calls.map(({ arguments: [, key] }) => key),
      [projectKey],
    );
    assert.equal(firstChanged.mock.callCount(), 1);
    assert.equal(secondChanged.mock.callCount(), 0);
    assert.deepEqual(await savedProjects(open()), { [mixedId]: renamed.name });
  });

  for (const scenario of [
    "create/create",
    "create/create same name",
    "rename/rename distinct",
    "rename/rename same",
    "delete/delete distinct",
    "delete/delete same",
    "delete/rename",
    "delete/create",
  ] as const) {
    test(`project transaction ordering: ${scenario}, reversed=${reversed}`, async (t) => {
      const { open, overlap, storage } = demoTabs(t);
      const aId = "demo_project_qa_one";
      const bId = "demo_project_qa_two";
      storage.setItem(
        projectKey,
        JSON.stringify([
          mixed.project,
          { ...mixed.project, id: aId, name: "Seed A" },
          { ...mixed.project, id: bId, name: "Seed B" },
        ]),
      );
      const a = open();
      const b = open();
      const expected = await savedProjects(a);
      assert.deepEqual(await savedProjects(b), expected);
      const plans = {
        "create/create": [() => create(a, "Created A"), () => create(b, "Created B")],
        "create/create same name": [
          () => create(a, "Created project"),
          () => create(b, "Created project"),
        ],
        "rename/rename distinct": [
          () => rename(a, aId, "Renamed A"),
          () => rename(b, bId, "Renamed B"),
        ],
        "rename/rename same": [
          () => rename(a, aId, "Renamed A"),
          () => rename(b, aId, "Renamed B"),
        ],
        "delete/delete distinct": [() => remove(a, aId), () => remove(b, bId)],
        "delete/delete same": [() => remove(a, aId), () => remove(b, aId)],
        "delete/rename": [() => remove(a, aId), () => rename(b, aId, "Renamed B")],
        "delete/create": [() => remove(a, aId), () => create(b, "Created B")],
      };
      const [first, second] = await overlap(
        reversed ? [...plans[scenario]].reverse() : plans[scenario],
      );
      assert.ok(first && typeof first === "object" && "ok" in first && first.ok);
      assert.ok(second && typeof second === "object" && "ok" in second);
      if (scenario === "delete/delete same" || (scenario === "delete/rename" && !reversed)) {
        assert.equal(second.ok, false);
        assert.ok("status" in second && second.status === 404);
      } else {
        assert.equal(second.ok, true);
      }
      if (scenario.startsWith("delete")) delete expected[aId];
      if (scenario === "delete/delete distinct") delete expected[bId];
      if (scenario === "rename/rename distinct") {
        expected[aId] = "Renamed A";
        expected[bId] = "Renamed B";
      }
      if (scenario === "rename/rename same") expected[aId] = reversed ? "Renamed A" : "Renamed B";
      for (const result of [first, second]) {
        if (
          result.ok &&
          "data" in result &&
          result.data &&
          typeof result.data === "object" &&
          "id" in result.data &&
          "name" in result.data &&
          String(result.data.name).startsWith("Created")
        ) {
          assert.equal(expected[String(result.data.id)], undefined);
          expected[String(result.data.id)] = String(result.data.name);
        }
      }
      for (const tab of [a, b, open()]) assert.deepEqual(await savedProjects(tab), expected);
    });
  }

  for (const scenario of [
    "undo/undo distinct",
    "undo/undo same",
    "revert/undo",
    "revert/revert",
  ] as const) {
    test(`archive transaction ordering: ${scenario}, reversed=${reversed}`, async (t) => {
      const { open, overlap } = demoTabs(t);
      const a = open();
      const b = open();
      await Promise.all([undoneChanges(a), undoneChanges(b), a.mediaReady, b.mediaReady]);
      const plans = {
        "undo/undo distinct": [() => undo(a, "opening"), () => undo(b, "length")],
        "undo/undo same": [() => undo(a, "opening"), () => undo(b, "opening")],
        "revert/undo": [() => revert(a), () => undo(b, "opening")],
        "revert/revert": [() => revert(a), () => revert(b)],
      };
      const results = await overlap(reversed ? [...plans[scenario]].reverse() : plans[scenario]);
      assert.deepEqual(
        results.map((result) => (result as { kind: string }).kind),
        [
          "success",
          scenario === "undo/undo distinct" || (scenario === "revert/undo" && reversed)
            ? "success"
            : "conflict",
        ],
      );
      const expected = scenario.startsWith("revert")
        ? ["opening", "length", "captions"]
        : scenario.endsWith("distinct")
          ? ["opening", "length"]
          : ["opening"];
      for (const tab of [a, b, open()]) assert.deepEqual(await undoneChanges(tab), expected);
    });
  }
}

test("v1 selection and media-only reset survive concurrent upgrade and collision import", async (t) => {
  const { open, factory, storage, snapshot } = demoTabs(t);
  const v1 = factory.open("editagent-demo:media-selection", 1);
  v1.onupgradeneeded = () => {
    const store = v1.result.createObjectStore("selections");
    store.put({ added: true, removed: [] }, mixedMediaKey);
    store.put(true, "legacy-reset");
  };
  (await idbResult(v1)).close();
  storage.setItem(projectKey, JSON.stringify(legacyCollision));
  storage.setItem(historyKey, '["opening"]');
  storage.setItem(mixedMediaKey, '{"added":false,"removed":[]}');
  const read = t.mock.method(storage, "getItem");
  const a = open();
  const b = open();
  const [aList, bList, aUndone, bUndone] = await Promise.all([
    savedProjects(a),
    savedProjects(b),
    undoneChanges(a),
    undoneChanges(b),
    a.mediaReady,
    b.mediaReady,
  ]);
  assert.deepEqual(aList, bList);
  assert.deepEqual(
    Object.values(aList),
    legacyCollision.map(({ name }) => name),
  );
  assert.equal(aList.demo_project_1, "QA First Create");
  assert.equal(new Set(Object.keys(aList)).size, legacyCollision.length);
  assert.deepEqual(aUndone, ["opening"]);
  assert.deepEqual(bUndone, aUndone);
  const [media, , , metadata] = await snapshot();
  assert.deepEqual(media, { [mixedMediaKey]: { added: true, removed: [] }, "legacy-reset": true });
  assert.equal(metadata![projectKey], true);
  assert.equal(metadata![historyKey], true);
  assert.deepEqual(
    read.mock.calls.map(({ arguments: [key] }) => key).sort(),
    [projectKey, historyKey].sort(),
  );
  storage.setItem(projectKey, JSON.stringify(legacyCollision.slice(0, 1)));
  assert.deepEqual(await savedProjects(open()), aList);
  const newer = await create(open(), "After reload");
  assert.ok(newer.ok);
  assert.equal(aList[newer.data.id], undefined);
  assert.equal((await a.demoMedia!.resetSelection()).kind, "success");
  const after = await create(open(), "After reset");
  assert.ok(after.ok);
  assert.notEqual(after.data.id, newer.data.id);
  assert.equal(aList[after.data.id], undefined);
  assert.deepEqual(await undoneChanges(b), []);
});

for (const raw of [undefined, "{", '["not a project"]']) {
  test(`concurrent default project import with legacy value ${raw}`, async (t) => {
    const { open, storage } = demoTabs(t);
    if (raw) {
      storage.setItem(projectKey, raw);
      storage.setItem(historyKey, '{"invalid":true}');
    }
    const read = t.mock.method(storage, "getItem");
    const a = open();
    const b = open();
    assert.deepEqual(await Promise.all([savedProjects(a), savedProjects(b)]), [
      { [mixedId]: mixed.project.name },
      { [mixedId]: mixed.project.name },
    ]);
    assert.deepEqual(await Promise.all([undoneChanges(a), undoneChanges(b)]), [[], []]);
    for (const key of [projectKey, historyKey]) {
      assert.equal(read.mock.calls.filter(({ arguments: [actual] }) => key === actual).length, 1);
    }
  });
}

for (const resetFirst of [true, false]) {
  test(`all-store reset orders each mutation, reset first=${resetFirst}`, async (t) => {
    const { open, overlap, storage, snapshot } = demoTabs(t);
    storage.setItem(projectKey, JSON.stringify(legacyCollision.slice(0, 2)));
    storage.setItem(historyKey, '["length"]');
    storage.setItem(mixedMediaKey, '{"added":false,"removed":["old-selection"]}');
    const a = open();
    const b = open();
    const c = open();
    const d = open();
    const e = open();
    const f = open();
    const g = open();
    const h = open();
    await Promise.all([
      savedProjects(a),
      undoneChanges(b),
      ...[a, b, c, d, e, f, g, h].map((tab) => tab.mediaReady),
    ]);
    const writeActions = [
      () => create(a, "New project"),
      () => rename(b, "demo_project_1", "Renamed project"),
      () => remove(c, "demo_project_1"),
      () => undo(d, "opening"),
      () => revert(e),
      () => f.demoMedia!.addSample(mixedId),
      () => g.demoMedia!.removeSample(mixedId, mixed.media[0]!.library.id),
    ];
    const reset = () => h.demoMedia!.resetSelection();
    const results = await overlap(resetFirst ? [reset, ...writeActions] : [...writeActions, reset]);
    const mutations = (resetFirst ? results.slice(1) : results.slice(0, -1)) as [
      Awaited<ReturnType<typeof create>>,
      Awaited<ReturnType<typeof rename>>,
      Awaited<ReturnType<typeof remove>>,
      Awaited<ReturnType<typeof undo>>,
      Awaited<ReturnType<typeof revert>>,
      { kind: string },
      { kind: string },
    ];
    assert.ok(mutations[0].ok);
    assert.equal(mutations[1].ok, !resetFirst);
    assert.equal(mutations[2].ok, !resetFirst);
    for (const result of mutations.slice(3) as { kind: string }[])
      assert.equal(result.kind, "success");
    assert.deepEqual(resetFirst ? results[0] : results.at(-1), {
      kind: "success",
      data: undefined,
    });
    const [media, projects, history, metadata] = await snapshot();
    assert.equal(metadata!["workspace-reset"], true);
    assert.equal(media!["legacy-reset"], true);
    assert.deepEqual(Object.keys(projects!), resetFirst ? [projectKey] : []);
    assert.deepEqual(Object.keys(history!), resetFirst ? [historyKey] : []);
    assert.deepEqual(
      await savedProjects(open()),
      resetFirst
        ? { [mixedId]: mixed.project.name, [mutations[0].data.id]: "New project" }
        : { [mixedId]: mixed.project.name },
    );
    assert.deepEqual(
      await undoneChanges(open()),
      resetFirst ? ["opening", "length", "captions"] : [],
    );
    assert.deepEqual(
      media![mixedMediaKey],
      resetFirst ? { added: true, removed: [mixed.media[0]!.library.id] } : undefined,
    );
  });
}

test("abort after the retirement request succeeds rolls back all stores and emits no committed change", async (t) => {
  const { open, snapshot, storage } = demoTabs(t);
  storage.setItem(projectKey, JSON.stringify(legacyCollision));
  storage.setItem(historyKey, '["opening"]');
  storage.setItem(mixedMediaKey, '{"added":true,"removed":[]}');
  const a = open();
  await Promise.all([savedProjects(a), undoneChanges(a), a.mediaReady]);
  const before = await snapshot();
  const notify = t.mock.fn();
  a.projects.subscribe!(notify);
  a.history.subscribeRuns!(notify);
  const put = IDBObjectStore.prototype.put;
  const inject = t.mock.method(
    IDBObjectStore.prototype,
    "put",
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      const request = put.apply(this, args);
      if (args[1] === "workspace-reset")
        request.addEventListener("success", () => this.transaction.abort());
      return request;
    },
  );
  assert.equal((await a.demoMedia!.resetSelection()).kind, "error");
  assert.deepEqual(await snapshot(), before);
  assert.equal(notify.mock.callCount(), 0);
  inject.mock.restore();
  assert.equal((await a.demoMedia!.resetSelection()).kind, "success");
  const [media, projects, history, metadata] = await snapshot();
  assert.deepEqual(media, { "legacy-reset": true });
  assert.deepEqual(projects, {});
  assert.deepEqual(history, {});
  assert.equal(metadata!["workspace-reset"], true);
  assert.equal(notify.mock.callCount(), 2);
});

test("archive and project abort, quota and unavailable failures cannot write partial state", async (t) => {
  const { open, snapshot } = demoTabs(t);
  const a = open();
  await Promise.all([savedProjects(a), undoneChanges(a), a.mediaReady]);
  const before = await snapshot();
  const put = IDBObjectStore.prototype.put;
  for (const error of ["QuotaExceededError", "AbortError"]) {
    const inject = t.mock.method(
      IDBObjectStore.prototype,
      "put",
      function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
        if (error === "QuotaExceededError") throw new DOMException("Injected quota failure", error);
        const request = put.apply(this, args);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      },
    );
    assert.equal((await create(a, "Failed write")).ok, false);
    assert.equal((await undo(a, "opening")).kind, "error");
    inject.mock.restore();
    assert.deepEqual(await snapshot(), before);
  }
  const noIDB = workspace(mixed.scenarioId, { mediaIndexedDB: null });
  t.after(() => noIDB.dispose());
  assert.equal((await noIDB.projects.listProjects()).ok, false);
  assert.equal((await create(noIDB, "Failed write")).ok, false);
  assert.equal((await undo(noIDB, "opening")).kind, "error");
  assert.deepEqual(await snapshot(), before);
});
