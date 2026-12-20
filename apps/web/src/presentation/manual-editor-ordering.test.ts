import "./dom-setup";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { test } from "node:test";
import * as React from "react";
import {
  fireEvent,
  getByLabelText,
  getByRole,
  queryByRole,
  queryByLabelText,
} from "@testing-library/dom";
import type { EditorApi, EditorTimeline } from "../editor-contract";

type Ordering = "before-passive" | "after-passive";
type Phase = { phase: string; values: (string | null)[] };

// Node's test runner isolates each file. Install React's scheduler mock before
// loading ReactDOM here so the real component can pause at its first paint.
const requireFromTest = createRequire(__filename);
const fromReactDOM = createRequire(requireFromTest.resolve("react-dom"));
const scheduler = fromReactDOM("scheduler/unstable_mock") as {
  unstable_flushUntilNextPaint(): boolean;
  unstable_flushAllWithoutAsserting(): boolean;
  unstable_clearLog(): unknown[];
};
const schedulerPath = fromReactDOM.resolve("scheduler");
const schedulerModule = new Module(schedulerPath);
schedulerModule.exports = scheduler;
schedulerModule.loaded = true;
requireFromTest.cache[schedulerPath] = schedulerModule;
const { createRoot } = requireFromTest("react-dom/client") as typeof import("react-dom/client");
const { ManualEditor } = requireFromTest("./manual-editor") as typeof import("./manual-editor");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);

async function scheduledDraftScenario(ordering: Ordering, phases: Phase[]) {
  assert.ok(["before-passive", "after-passive"].includes(ordering));
  const project = "018f6b6e-7c3a-7000-8000-000000000001";
  const id = "018f6b6e-7c3a-7000-8000-000000000002";
  const clip = "018f6b6e-7c3a-7000-8000-000000000003";
  const other = "018f6b6e-7c3a-7000-8000-000000000004";
  const names = [
    "Trim start (timeline seconds)",
    "Trim end (timeline seconds)",
    "Split at (timeline seconds)",
  ] as const;
  const fixture = (): EditorTimeline => ({
    stateSha256: "a".repeat(64),
    timeline: {
      id,
      projectId: project,
      composition: {
        width: 640,
        height: 360,
        durationUs: "2000000",
        frameRate: { numerator: "30", denominator: "1" },
      },
      tracks: [
        {
          id,
          clips: [
            { id: clip, sourceId: id, inPoint: "0", outPoint: "2000000", timelineStartUs: "0" },
          ],
        },
      ],
    },
  });
  const input = (index: number) => getByLabelText<HTMLInputElement>(document.body, names[index]!);
  const values = () => names.map((_, i) => input(i).value);
  const disabled = () => names.map((_, i) => input(i).disabled);
  function flush(phase: string, paint = false) {
    if (paint) scheduler.unstable_flushUntilNextPaint();
    else scheduler.unstable_flushAllWithoutAsserting();
    scheduler.unstable_clearLog();
    phases.push({
      phase,
      values: names.map((n) => queryByLabelText<HTMLInputElement>(document.body, n)?.value ?? null),
    });
  }
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  type ReadResult = Awaited<ReturnType<EditorApi["read"]>>;
  const reads: { signal: AbortSignal | undefined; resolve: (result: ReadResult) => void }[] = [];
  const unexpected = async () => {
    throw Error("Unexpected mutation in a read/coordinate regression");
  };
  const api: EditorApi = {
    read: (_project, _timelineId, signal) =>
      new Promise((resolve) => reads.push({ signal, resolve })),
    create: unexpected,
    edit: unexpected,
    render: unexpected,
    job: unexpected,
    cancel: unexpected,
    download: unexpected,
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (timelineId: string) =>
    root.render(
      React.createElement(ManualEditor, {
        projectId: project,
        initialTimelineId: timelineId,
        api,
      }),
    );
  const reload = async () => {
    fireEvent.click(getByRole(document.body, "button", { name: "Reload saved timeline" }));
    await tick();
    flush("pending-read");
    assert.deepEqual(disabled(), [true, true, true]);
  };
  const respond = async (index: number, result: ReadResult, phase: string, paint = false) => {
    assert.ok(reads[index]);
    reads[index].resolve(result);
    await tick();
    flush(phase, paint);
    if (!paint) {
      await tick();
      flush(phase + "-settled");
    }
  };
  let mounted = true;
  try {
    render(id);
    await tick();
    flush("mount");
    assert.equal(reads.length, 1);
    await respond(0, { ok: true, data: fixture() }, "first-paint", true);
    const firstPaint = values();
    if (ordering === "after-passive") flush("control-initialization");
    assert.deepEqual(disabled(), [false, false, false]);
    fireEvent.change(input(1), { target: { value: "1.6" } });
    fireEvent.change(input(0), { target: { value: "0.3" } });
    fireEvent.change(input(2), { target: { value: "0.7" } });
    await tick();
    flush("typed-draft", true);
    await reload();
    assert.equal(reads.length, 2);
    const unchanged = fixture();
    unchanged.stateSha256 = "b".repeat(64);
    await respond(1, { ok: true, data: unchanged }, "unchanged-response");
    assert.deepEqual(disabled(), [false, false, false]);
    assert.equal(input(1).value, "1.6");
    assert.deepEqual(values(), ["0.3", "1.6", "0.7"]);
    if (ordering === "before-passive") assert.deepEqual(firstPaint, ["0", "2", "1"]);

    await reload();
    const changed = fixture();
    changed.stateSha256 = "c".repeat(64);
    Object.assign(changed.timeline.tracks[0]!.clips[0]!, {
      inPoint: "200000",
      outPoint: "1600000",
      timelineStartUs: "100000",
    });
    await respond(2, { ok: true, data: changed }, "changed-clip", ordering === "before-passive");
    assert.deepEqual(values(), ["0.1", "1.5", "0.8"]);

    await reload();
    assert.equal(reads.length, 4);
    render(other);
    await tick();
    flush("superseding-navigation");
    assert.equal(reads.length, 5);
    assert.equal(reads[3]!.signal!.aborted, true);
    const fresh = fixture();
    fresh.timeline.id = other;
    fresh.stateSha256 = "d".repeat(64);
    fresh.timeline.tracks[0]!.clips[0]!.id = other;
    await respond(4, { ok: true, data: fresh }, "fresh-timeline", ordering === "before-passive");
    assert.deepEqual(values(), ["0", "2", "1"]);
    await respond(3, { ok: false, status: 403, message: "Access denied." }, "stale-denial");
    assert.equal(
      getByRole(document.body, "region", { name: "Timeline" }).getAttribute("data-timeline-id"),
      other,
    );
    assert.equal(queryByRole(document.body, "alert"), null);

    await reload();
    await respond(5, { ok: false, status: 403, message: "Access denied." }, "active-denial");
    assert.equal(queryByRole(document.body, "region", { name: "Timeline" }), null);
    assert.equal(queryByLabelText(document.body, names[1]), null);
    render(id);
    await tick();
    flush("pending-unmount");
    assert.equal(reads.length, 7);
    root.unmount();
    mounted = false;
    flush("unmount");
    assert.equal(reads[6]!.signal!.aborted, true);
    await respond(6, { ok: true, data: fixture() }, "late-after-unmount");
    assert.equal(host.childNodes.length, 0);
    return { status: "PASS", ordering, reads: reads.length };
  } finally {
    if (mounted) {
      root.unmount();
      scheduler.unstable_flushAllWithoutAsserting();
    }
    scheduler.unstable_clearLog();
    host.remove();
  }
}

test("first interactive paint and deferred reads preserve user drafts under either effect ordering", async (t) => {
  for (const ordering of ["before-passive", "after-passive"] as const) {
    await t.test(ordering, { timeout: 10_000 }, async (trial) => {
      const phases: Phase[] = [];
      try {
        const result = await scheduledDraftScenario(ordering, phases);
        assert.equal(result.status, "PASS");
        assert.equal(result.ordering, ordering);
        assert.equal(result.reads, 7);
      } catch (error) {
        trial.diagnostic(JSON.stringify({ ordering, phases }));
        throw error;
      }
    });
  }
});
