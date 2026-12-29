import assert from "node:assert/strict";
import { test } from "node:test";
import { draftKey, EMPTY_DRAFT, readDraft, writeDraft } from "./new-project-draft";

const USER = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e50";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const draft = {
  step: 2,
  name: "إطلاق",
  prompt: "Keep the best moments",
  brief: { platform: "tiktok", aspectRatio: "1:1", durationSeconds: 45 },
  projectId: PROJECT,
} as const;

test("a draft round-trips for its own account only", () => {
  const storage = memoryStorage();
  writeDraft(storage, USER, draft);
  assert.deepEqual(readDraft(storage, USER), draft);
  assert.equal(readDraft(storage, PROJECT), null);
});

test("an empty or finished draft leaves nothing behind", () => {
  const storage = memoryStorage();
  for (const cleared of [null, EMPTY_DRAFT]) {
    writeDraft(storage, USER, draft);
    writeDraft(storage, USER, cleared);
    assert.equal(storage.values.size, 0);
  }
});

test("a damaged draft is ignored and an unknown step is bounded", () => {
  const storage = memoryStorage();
  const read = (value: unknown) => {
    storage.setItem(draftKey(USER), typeof value === "string" ? value : JSON.stringify(value));
    return readDraft(storage, USER);
  };
  for (const damaged of [
    "{",
    "null",
    "[]",
    { ...draft, step: "2" },
    { ...draft, name: 1 },
    { ...draft, projectId: "../admin" },
    { ...draft, brief: { ...draft.brief, platform: "vhs" } },
    { ...draft, brief: { ...draft.brief, durationSeconds: 9999 } },
    { ...draft, brief: null },
  ])
    assert.equal(read(damaged), null);
  assert.equal(read({ ...draft, step: 40 })?.step, 3);
});

test("blocked storage does not break the wizard", () => {
  const blocked = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(readDraft(blocked, USER), null);
  writeDraft(blocked, USER, draft);
  writeDraft(blocked, USER, null);
});
