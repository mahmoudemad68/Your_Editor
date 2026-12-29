import { IDBFactory } from "fake-indexeddb";
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoFixture } from "./scenarios";
import { createDemoWorkspace } from "./workspace";

const SCENARIO = "podcast-en";
const PROJECT = "demo_project_podcast_en";
const TIMELINE = "demo_timeline_podcast_en";

function setup() {
  const demo = createDemoWorkspace(SCENARIO, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
  });
  const fixture = demoFixture(SCENARIO);
  assert.ok(demo && fixture && fixture.editedTimeline);
  return { demo, fixture, prepared: fixture.editedTimeline };
}

const signal = () => new AbortController().signal;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("demo edits apply the prepared result only for the exact prepared trim", async () => {
  const { demo, fixture, prepared } = setup();
  try {
    const original = fixture.timeline;
    const clip = prepared.timeline.tracks[0]!.clips[0]!;
    const start = BigInt(clip.timelineStartUs);
    const end = start + BigInt(clip.outPoint) - BigInt(clip.inPoint);
    const body = (startUs: string, endUs: string) => ({
      clipId: clip.id,
      startUs,
      endUs,
      stateSha256: original.stateSha256,
      requestId: "req_1",
    });

    const split = await demo.editor.edit(
      PROJECT,
      TIMELINE,
      "split",
      {
        clipId: clip.id,
        atUs: "1000000",
        stateSha256: original.stateSha256,
        requestId: "req_2",
      } as never,
      signal(),
    );
    assert.deepEqual(split.ok ? null : split.status, 422);
    const near = await demo.editor.edit(
      PROJECT,
      TIMELINE,
      "trim",
      body(String(start), String(end - 1n)) as never,
      signal(),
    );
    assert.deepEqual(
      near.ok ? null : near.status,
      422,
      "one microsecond off is not the prepared trim",
    );
    const unchanged = await demo.editor.read(PROJECT, TIMELINE, signal());
    assert.ok(unchanged.ok);
    assert.equal(unchanged.data.stateSha256, original.stateSha256);

    const stale = await demo.editor.edit(
      PROJECT,
      TIMELINE,
      "trim",
      {
        ...body(String(start), String(end)),
        stateSha256: "f".repeat(64),
      } as never,
      signal(),
    );
    assert.deepEqual(stale.ok ? null : stale.status, 409);

    const exact = await demo.editor.edit(
      PROJECT,
      TIMELINE,
      "trim",
      body(String(start), String(end)) as never,
      signal(),
    );
    assert.ok(exact.ok);
    assert.equal(exact.data.stateSha256, prepared.stateSha256);
  } finally {
    demo.dispose();
  }
});

test("demo undo and redo move between the two snapshots with a hash check", async () => {
  const { demo, fixture, prepared } = setup();
  try {
    const nothing = await demo.history.undoTimeline(
      PROJECT,
      TIMELINE,
      fixture.timeline.stateSha256,
    );
    assert.equal(nothing.kind, "unavailable");
    assert.equal(nothing.kind === "unavailable" && nothing.reason, "NO_PREPARED_RESULT");

    const redo = await demo.history.redoTimeline(PROJECT, TIMELINE, fixture.timeline.stateSha256);
    assert.equal(redo.kind, "success");
    assert.equal(redo.kind === "success" && redo.data.stateSha256, prepared.stateSha256);

    const stale = await demo.history.undoTimeline(PROJECT, TIMELINE, fixture.timeline.stateSha256);
    assert.equal(stale.kind, "conflict", "undo needs the current hash");

    const undo = await demo.history.undoTimeline(PROJECT, TIMELINE, prepared.stateSha256);
    assert.equal(undo.kind, "success");
    assert.equal(undo.kind === "success" && undo.data.stateSha256, fixture.timeline.stateSha256);

    const other = await demo.history.undoTimeline("demo_project_other", TIMELINE, "a".repeat(64));
    assert.equal(other.kind, "not-found");
  } finally {
    demo.dispose();
  }
});

test("a demo run that requires approval stops before its first change", async () => {
  const { demo, fixture, prepared } = setup();
  try {
    const started = await demo.agent.startFromPrompt(PROJECT, {
      prompt: "Make a 45-second Reel",
      timelineId: TIMELINE,
      stateSha256: fixture.timeline.stateSha256,
      requireApproval: true,
    });
    assert.equal(started.kind, "success");
    if (started.kind !== "success") return;
    const runId = started.data.runId;

    const early = await demo.agent.approveRun(PROJECT, runId);
    let run = started.data;
    for (let attempt = 0; attempt < 400 && run.status !== "awaiting-approval"; attempt += 1) {
      await sleep(2);
      const read = await demo.agent.readRun(PROJECT, runId);
      assert.equal(read.kind, "success");
      if (read.kind === "success") run = read.data;
    }
    // Approving before the gate is reached is refused; the run then waits at the gate.
    if (early.kind !== "success") assert.equal(early.kind, "conflict");
    assert.equal(run.status, "awaiting-approval");
    assert.ok(run.stages.some((stage) => stage.status === "needs-approval"));
    const before = await demo.editor.read(PROJECT, TIMELINE, signal());
    assert.ok(before.ok);
    assert.equal(before.data.stateSha256, fixture.timeline.stateSha256, "nothing applied yet");

    const approved = await demo.agent.approveRun(PROJECT, runId);
    assert.equal(approved.kind, "success");
    for (let attempt = 0; attempt < 400 && run.status !== "completed"; attempt += 1) {
      await sleep(2);
      const read = await demo.agent.readRun(PROJECT, runId);
      if (read.kind === "success") run = read.data;
    }
    assert.equal(run.status, "completed");
    const after = await demo.editor.read(PROJECT, TIMELINE, signal());
    assert.ok(after.ok);
    assert.equal(after.data.stateSha256, prepared.stateSha256);

    const again = await demo.agent.approveRun(PROJECT, runId);
    assert.equal(again.kind, "conflict", "a finished run cannot be approved again");
  } finally {
    demo.dispose();
  }
});

test("archived sample runs are marked archived (QA-UII1-6)", async () => {
  const { demo } = setup();
  try {
    const runs = await demo.history.listRuns(PROJECT);
    assert.equal(runs.kind, "success");
    const archived = runs.kind === "success" ? runs.data.runs.filter((run) => run.archived) : [];
    assert.ok(archived.length > 0, "the scenario has an archived sample run");
    for (const run of archived) assert.equal(run.archived, true);
  } finally {
    demo.dispose();
  }
});

test("history.undoChange and history.undo are scripted independently (QA-UII1-6)", async () => {
  const runId = async (demo: NonNullable<ReturnType<typeof createDemoWorkspace>>) => {
    const runs = await demo.history.listRuns(PROJECT);
    assert.equal(runs.kind, "success");
    return runs.kind === "success" ? runs.data.runs.find((run) => run.archived)!.runId : "";
  };
  const changeFails = createDemoWorkspace(SCENARIO, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
    script: { "history.undoChange": "failure" },
  });
  const timelineFails = createDemoWorkspace(SCENARIO, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
    script: { "history.undo": "failure" },
  });
  const fixture = demoFixture(SCENARIO);
  assert.ok(changeFails && timelineFails && fixture?.editedTimeline);
  try {
    const failedChange = await changeFails.history.undoRunChange!(
      PROJECT,
      await runId(changeFails),
      "change",
    );
    assert.equal(failedChange.kind, "error");
    // The timeline undo of the same workspace keeps its own (unscripted) behaviour.
    await changeFails.history.redoTimeline(PROJECT, TIMELINE, fixture.timeline.stateSha256);
    const undo = await changeFails.history.undoTimeline(
      PROJECT,
      TIMELINE,
      fixture.editedTimeline.stateSha256,
    );
    assert.equal(undo.kind, "success");

    await timelineFails.history.redoTimeline(PROJECT, TIMELINE, fixture.timeline.stateSha256);
    const failedUndo = await timelineFails.history.undoTimeline(
      PROJECT,
      TIMELINE,
      fixture.editedTimeline.stateSha256,
    );
    assert.equal(failedUndo.kind, "error");
    const change = await timelineFails.history.undoRunChange!(
      PROJECT,
      await runId(timelineFails),
      "change",
    );
    assert.notEqual(change.kind, "error", "the run-change undo is not scripted to fail");
  } finally {
    changeFails.dispose();
    timelineFails.dispose();
  }
});
