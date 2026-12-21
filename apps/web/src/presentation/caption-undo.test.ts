import assert from "node:assert/strict";
import { test } from "node:test";
import { captionUndo, isCaptionUndoTarget } from "./caption-undo";

const shown = "a".repeat(64),
  other = "b".repeat(64),
  command = "018f6b6e-7c3a-7000-8000-000000000009";

test("Undo targets only the server's caller-specific command for the revision on screen", () => {
  assert.deepEqual(captionUndo(shown, { stateSha256: shown, commandId: command }), {
    kind: "ready",
    commandId: command,
  });
  assert.deepEqual(captionUndo(shown, { stateSha256: shown, commandId: null }), { kind: "none" });
});

test("Undo is unavailable while checking, after a failed check, or for another revision", () => {
  assert.deepEqual(captionUndo(shown, null), { kind: "checking" });
  assert.deepEqual(captionUndo(shown, "failed"), { kind: "unknown" });
  assert.deepEqual(captionUndo(shown, { stateSha256: other, commandId: command }), {
    kind: "unknown",
  });
  assert.deepEqual(captionUndo(undefined, { stateSha256: shown, commandId: command }), {
    kind: "unknown",
  });
});

test("the undo-target response shape is closed and never carries an actor", () => {
  assert.equal(isCaptionUndoTarget({ stateSha256: shown, commandId: command }), true);
  assert.equal(isCaptionUndoTarget({ stateSha256: shown, commandId: null }), true);
  for (const value of [
    null,
    [],
    { stateSha256: shown },
    { stateSha256: "A".repeat(64), commandId: null },
    { stateSha256: shown, commandId: "not-a-command" },
    { stateSha256: shown, commandId: 7 },
    { stateSha256: shown, commandId: command, actorId: command },
  ])
    assert.equal(isCaptionUndoTarget(value), false);
});
