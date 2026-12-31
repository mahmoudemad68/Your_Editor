import assert from "node:assert/strict";
import { test } from "node:test";
import { editBlockReason, GUARD_REASON, type EditGuardState, type EditIntent } from "./edit-guard";

const idle: EditGuardState = {
  readOnly: null,
  trackLocked: false,
  conflict: false,
  online: true,
  running: false,
  captionSaving: false,
  busy: false,
};
const ALL: EditIntent[] = [
  "draft",
  "create",
  "trim",
  "split",
  "render",
  "history",
  "caption",
  "panel",
  "audio",
  "cancel",
  "download",
  "reload",
];
const allowed = (state: Partial<EditGuardState>) =>
  ALL.filter((intent) => editBlockReason(intent, { ...idle, ...state }) === null);

test("an idle editor allows every intent", () => {
  assert.deepEqual(allowed({}), ALL);
});

test("a running export blocks every timeline change and a second render, not cancel", () => {
  assert.deepEqual(allowed({ running: true }), ["cancel", "download", "reload"]);
  assert.equal(editBlockReason("split", { ...idle, running: true }), GUARD_REASON.running);
});

test("a caption save or any request in flight blocks everything", () => {
  assert.deepEqual(allowed({ captionSaving: true }), []);
  assert.equal(editBlockReason("split", { ...idle, captionSaving: true }), GUARD_REASON.caption);
  assert.deepEqual(allowed({ busy: true }), []);
  assert.equal(editBlockReason("trim", { ...idle, busy: true }), GUARD_REASON.busy);
});

test("conflict and offline block saves but keep the local draft editable", () => {
  assert.deepEqual(allowed({ conflict: true }), ["draft", "cancel", "download", "reload"]);
  assert.deepEqual(allowed({ online: false }), ["draft", "cancel", "download", "reload"]);
  assert.equal(editBlockReason("render", { ...idle, online: false }), GUARD_REASON.offline);
});

test("view-only access and a locked video track name their own reason first", () => {
  const readOnly = "You have view access only. Editing is disabled.";
  assert.deepEqual(allowed({ readOnly }), ["download", "reload"]);
  assert.equal(editBlockReason("split", { ...idle, readOnly, busy: true }), readOnly);
  assert.deepEqual(allowed({ trackLocked: true }), [
    "create",
    "render",
    "history",
    "caption",
    "audio",
    "cancel",
    "download",
    "reload",
  ]);
  assert.equal(
    editBlockReason("split", { ...idle, trackLocked: true, running: true }),
    GUARD_REASON.locked,
  );
});

test("clip effects and audio commands honour their own track locks and shared write guards", () => {
  assert.equal(editBlockReason("panel", { ...idle, trackLocked: true }), GUARD_REASON.locked);
  assert.equal(editBlockReason("audio", { ...idle, trackLocked: true }), null);
  assert.equal(editBlockReason("panel", { ...idle, audioTrackLocked: true }), null);
  assert.equal(
    editBlockReason("audio", { ...idle, audioTrackLocked: true }),
    GUARD_REASON.audioLocked,
  );
  for (const intent of ["panel", "audio"] as const) {
    assert.equal(editBlockReason(intent, { ...idle, running: true }), GUARD_REASON.running);
    assert.equal(editBlockReason(intent, { ...idle, conflict: true }), GUARD_REASON.conflict);
    assert.equal(editBlockReason(intent, { ...idle, online: false }), GUARD_REASON.offline);
  }
});

test("an unsaved trim draft blocks only the silence edit and the agent run that would discard it", () => {
  assert.deepEqual(allowed({ trimDraft: true }), ALL);
  for (const intent of ["silence", "run"] as const) {
    assert.equal(editBlockReason(intent, idle), null);
    assert.equal(editBlockReason(intent, { ...idle, trimDraft: true }), GUARD_REASON.trimDraft);
    assert.equal(
      editBlockReason(intent, { ...idle, trimDraft: true, running: true }),
      GUARD_REASON.running,
    );
  }
});

test("an agent run needs edit access and the latest saved timeline", () => {
  const readOnly = "You have view access only. Editing is disabled.";
  for (const [state, reason] of [
    [{ readOnly }, readOnly],
    [{ trackLocked: true }, GUARD_REASON.locked],
    [{ conflict: true }, GUARD_REASON.conflict],
    [{ online: false }, GUARD_REASON.offline],
  ] as const)
    assert.equal(editBlockReason("run", { ...idle, ...state }), reason);
});
