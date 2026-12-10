import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaptionTrack, EditorTimeline } from "../../editor-contract";
import {
  clampUs,
  clipEnd,
  frameAt,
  frameUs,
  percent,
  seconds,
  secondsToUs,
  snapToFrame,
  stepFrameIndex,
  timecode,
  type FrameRate,
} from "./time";
import { captionItems, changedClipIds, clipLabel, lanesFor } from "./track-model";

const NTSC: FrameRate = { numerator: "30000", denominator: "1001" };
const THIRTY: FrameRate = { numerator: "30", denominator: "1" };

test("seconds text converts to integer microseconds exactly, without float rounding", () => {
  assert.equal(secondsToUs("0"), "0");
  assert.equal(secondsToUs("1.234567"), "1234567");
  assert.equal(secondsToUs("0.000001"), "1");
  assert.equal(secondsToUs("37.5"), "37500000");
  // 0.1 + 0.2 style values stay exact.
  assert.equal(secondsToUs("0.3"), "300000");
  assert.equal(secondsToUs("9999.999999"), "9999999999");
  for (const bad of ["", "-1", "1.2345678", "01", "1e3", "1.", " 1", "NaN"])
    assert.throws(() => secondsToUs(bad), /six decimal places/, bad);
  assert.equal(seconds("1234567"), "1.234567");
  assert.equal(seconds("37500000"), "37.5");
  assert.equal(seconds("0"), "0");
  assert.equal(seconds(secondsToUs("12.000001")), "12.000001");
});

test("frame mapping is rational: frameUs ceils, frameAt floors, and they round-trip", () => {
  assert.equal(frameUs(1n, THIRTY), 33334n);
  assert.equal(frameAt(33333n, THIRTY), 0n);
  assert.equal(frameAt(33334n, THIRTY), 1n);
  for (const rate of [THIRTY, NTSC, { numerator: "24", denominator: "1" }]) {
    for (const index of [0n, 1n, 2n, 29n, 30n, 1799n, 107_892n]) {
      assert.equal(frameAt(frameUs(index, rate), rate), index, `${rate.numerator}:${index}`);
    }
  }
});

test("snapToFrame returns the start of the containing frame and never moves forward", () => {
  for (const rate of [THIRTY, NTSC]) {
    for (const us of [0n, 1n, 33_333n, 33_334n, 1_000_000n, 45_678_901n, 3_600_000_001n]) {
      const snapped = snapToFrame(us, rate);
      assert.ok(snapped <= us, `${us} → ${snapped}`);
      assert.equal(frameAt(snapped, rate), frameAt(us, rate));
      assert.equal(snapToFrame(snapped, rate), snapped, "idempotent");
      assert.equal(typeof snapped, "bigint");
    }
  }
  // Stepping counts frame indexes, so ten steps land on frame 10 even at 30000/1001.
  for (const rate of [THIRTY, NTSC]) {
    const ten = stepFrameIndex(0n, 10n, rate, 10_000_000n);
    assert.equal(frameAt(ten, rate), 10n);
    assert.equal(ten, frameUs(10n, rate));
    assert.equal(stepFrameIndex(ten, -10n, rate, 10_000_000n), 0n);
    assert.equal(stepFrameIndex(ten, -50n, rate, 10_000_000n), 0n);
    assert.equal(stepFrameIndex(0n, 1_000_000n, rate, 10_000_000n), snapToFrame(10_000_000n, rate));
  }
  assert.equal(clampUs(-5n, 10n), 0n);
  assert.equal(clampUs(15n, 10n), 10n);
  assert.equal(clampUs(7n, 10n), 7n);
});

test("timecodes and percentages are computed from integer microseconds", () => {
  assert.equal(timecode(0n, THIRTY), "00:00:00:00");
  assert.equal(timecode(75_000_000n, THIRTY), "00:01:15:00");
  assert.equal(timecode(3_723_500_000n, THIRTY), "01:02:03:15");
  assert.equal(percent(1n, 3n), 33.333);
  assert.equal(percent(5n, 0n), 0);
});

const snapshot = (captions: CaptionTrack[] = []): EditorTimeline => ({
  stateSha256: "b".repeat(64),
  timeline: {
    id: "t",
    projectId: "p",
    composition: { width: 1920, height: 1080, durationUs: "20000000", frameRate: THIRTY },
    captionsV1: captions,
    tracks: [
      {
        id: "track",
        clips: [
          // Source 2s..6s placed at 0s; source 10s..14s placed at 10s.
          { id: "a", sourceId: "m", inPoint: "2000000", outPoint: "6000000", timelineStartUs: "0" },
          {
            id: "b",
            sourceId: "m",
            inPoint: "10000000",
            outPoint: "14000000",
            timelineStartUs: "10000000",
          },
        ],
      },
    ],
  },
});

const block = (startUs: string, endUs: string, text: string) => ({
  startUs,
  endUs,
  lines: [[{ text, startUs, endUs, confidence: null }]],
});

test("caption blocks map from source time onto retained clip ranges", () => {
  const caption = {
    id: "cap",
    assetId: "m",
    blocks: [
      block("1000000", "3000000", "straddles in-point"),
      block("7000000", "9000000", "cut away"),
      block("13000000", "15000000", "مرحبا"),
    ],
  } as unknown as CaptionTrack;
  const items = captionItems(snapshot([caption]));
  assert.deepEqual(
    items.map((item) => [item.text, item.from, item.to]),
    [
      ["straddles in-point", 0n, 1_000_000n],
      ["مرحبا", 13_000_000n, 14_000_000n],
    ],
  );
});

test("lanes keep the fixed order and changed clips are detected by saved fields", () => {
  const before = snapshot();
  assert.deepEqual(
    lanesFor(before).map((lane) => lane.kind),
    ["video", "audio", "text", "overlay", "caption"],
  );
  assert.equal(clipLabel(before, "b"), "Clip 2");
  assert.equal(clipEnd(before.timeline.tracks[0]!.clips[1]!), 14_000_000n);
  const after = structuredClone(before);
  after.timeline.tracks[0]!.clips[1]!.outPoint = "13000000";
  assert.deepEqual([...changedClipIds(before, after)], ["b"]);
  assert.equal(changedClipIds(null, after).size, 0);
});
