import assert from "node:assert/strict";
import { test } from "vitest";
import { createUuidV7 } from "../../kernel/id.js";
import {
  SetFontRole,
  SetProperty,
  SplitClip,
  TrimClip,
  applyCommand,
  applyInverse,
  restoreCommand,
} from "./commands.js";
import { diffTimelines } from "./timeline-diff.js";
import { Clip, Timeline, Track } from "./timeline.js";

const id = (n: number) => createUuidV7(1700000000000 + n, new Uint8Array(10).fill(n % 256));
const none = { added: 0, removed: 0, changed: 0 };
function initial(): Timeline {
  return new Timeline(id(1), id(2), 0n, {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: { numerator: 25n, denominator: 1n },
      durationUs: 10_000_000n,
    },
    sources: [{ id: id(3), kind: "video", durationUs: 10_000_000n }],
    tracks: [
      new Track(id(4), id(1), "video", [
        new Clip(id(10), id(4), 0n, 4_000_000n, { sourceId: id(3) }),
        new Clip(id(11), id(4), 4_000_000n, 10_000_000n, {
          sourceId: id(3),
          timelineStartUs: 4_000_000n,
        }),
      ]),
    ],
  });
}

test("a split adds one clip and changes one, and the way back removes it", () => {
  const before = initial(),
    after = applyCommand(
      before,
      SplitClip(id(20), id(1), {
        clipId: id(10),
        atUs: "2000000",
        rightClipId: id(12),
        rightEffectIds: [],
      }),
    ).timeline;
  const diff = diffTimelines(before, after);
  assert.deepEqual(diff, {
    durationUs: { before: "10000000", after: "10000000" },
    frame: { before: { width: 1920, height: 1080 }, after: { width: 1920, height: 1080 } },
    sources: none,
    tracks: none,
    clips: { added: 1, removed: 0, changed: 1 },
    transitions: none,
    captions: none,
    audioMixChanged: false,
    fontRolesChanged: false,
  });
  assert.deepEqual(diffTimelines(after, before).clips, { added: 0, removed: 1, changed: 1 });
  assert.deepEqual(diffTimelines(after, after).clips, none);
});

test("whole-timeline settings are flags", () => {
  const before = initial(),
    after = applyCommand(
      before,
      SetFontRole(id(20), id(1), { role: "captions", fontId: "inter" }),
    ).timeline,
    diff = diffTimelines(before, after);
  assert.equal(diff.fontRolesChanged, true);
  assert.equal(diff.audioMixChanged, false);
  assert.deepEqual(diff.clips, none);
});

test("a restore goes back over several edits exactly, and only from the state it names", () => {
  const first = initial(),
    second = applyCommand(
      first,
      TrimClip(id(20), id(1), { clipId: id(10), startUs: "1000000", endUs: "3000000" }),
    ).timeline,
    third = applyCommand(
      second,
      SetProperty(id(21), id(1), { clipId: id(11), key: "opacity", value: 0.5 }),
    ).timeline,
    restore = restoreCommand(third, first);
  assert.equal(
    JSON.stringify(applyInverse(third, restore).toSnapshot()),
    JSON.stringify(first.toSnapshot()),
  );
  assert.throws(() => applyInverse(second, restore), /precondition/);
});
