import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleCaptionUndo, type CaptionUndoCandidate } from "./caption-undo-eligibility.js";

const current = "a".repeat(64),
  stale = "b".repeat(64);
const id = (n: number) => `018f6b6e-7c3a-7000-8000-${n.toString(16).padStart(12, "0")}`;
const at = (ms: number) => new Date(Date.UTC(2026, 11, 20) + ms);
const receipt = (
  n: number,
  ms: number,
  status = "committed",
  resultSha256: string | null = current,
): CaptionUndoCandidate => ({ id: id(n), status, resultSha256, createdAt: at(ms) });

test("no receipts means no undo target, still bound to the revision", () => {
  assert.deepEqual(eligibleCaptionUndo(current, []), { stateSha256: current, commandId: null });
});

test("a committed receipt that produced an earlier revision is a stale inverse", () => {
  assert.equal(eligibleCaptionUndo(current, [receipt(1, 0, "committed", stale)]).commandId, null);
});

test("undone and admitted receipts are never undo targets", () => {
  assert.equal(
    eligibleCaptionUndo(current, [receipt(1, 2, "undone"), receipt(2, 1, "admitted", null)])
      .commandId,
    null,
  );
});

test("the newest committed receipt at the current hash wins over an older match", () => {
  const candidates = [receipt(1, 10), receipt(2, 30), receipt(3, 20)];
  assert.equal(eligibleCaptionUndo(current, candidates).commandId, id(2));
  assert.equal(eligibleCaptionUndo(current, [...candidates].reverse()).commandId, id(2));
});

test("a newer receipt for another revision does not hide an older exact match", () => {
  // Another change (e.g. a no-op or an undone later edit) left the Timeline at this result.
  const candidates = [receipt(1, 10), receipt(2, 20, "committed", stale), receipt(3, 30, "undone")];
  assert.equal(eligibleCaptionUndo(current, candidates).commandId, id(1));
});

test("equal timestamps fall back to the larger command id, matching the SQL order", () => {
  assert.equal(eligibleCaptionUndo(current, [receipt(4, 5), receipt(9, 5)]).commandId, id(9));
  assert.equal(eligibleCaptionUndo(current, [receipt(9, 5), receipt(4, 5)]).commandId, id(9));
});

test("an exact match older than more than 100 newer receipts is still found", () => {
  const newer = Array.from({ length: 150 }, (_, n) =>
    receipt(n + 10, 1000 + n, n % 2 ? "undone" : "committed", n % 2 ? current : stale),
  );
  assert.equal(eligibleCaptionUndo(current, [receipt(1, 0), ...newer]).commandId, id(1));
});
