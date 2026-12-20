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
  dropFrames,
  nominalFps,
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

const FILM: FrameRate = { numerator: "24000", denominator: "1001" };
const NTSC60: FrameRate = { numerator: "60000", denominator: "1001" };

test("timecode at fractional rates: frame field stays below the nominal rate, one frame one label", () => {
  assert.equal(nominalFps(NTSC), 30n);
  assert.equal(nominalFps(FILM), 24n);
  assert.equal(nominalFps(NTSC60), 60n);
  assert.equal(dropFrames(NTSC), 2n);
  assert.equal(dropFrames(NTSC60), 4n);
  assert.equal(dropFrames({ numerator: "60000", denominator: "2002" }), 2n);
  assert.equal(dropFrames(FILM), 0n);
  assert.equal(dropFrames(THIRTY), 0n);
  for (const [rate, frames] of [
    [NTSC, 40_000n],
    [FILM, 40_000n],
    [NTSC60, 80_000n],
    [THIRTY, 40_000n],
  ] as const) {
    const fps = nominalFps(rate);
    const seen = new Set<string>();
    let previous = "";
    for (let index = 0n; index < frames; index++) {
      const start = frameUs(index, rate);
      const label = timecode(start, rate);
      // The last microsecond of the frame carries the same label as its first.
      assert.equal(timecode(frameUs(index + 1n, rate) - 1n, rate), label, `${label} end`);
      const field = BigInt(label.slice(-2));
      assert.ok(field < fps, `${rate.numerator}/${rate.denominator} frame ${index} → ${label}`);
      assert.ok(!seen.has(label), `duplicate label ${label}`);
      assert.ok(label > previous, `labels increase: ${previous} → ${label}`);
      seen.add(label);
      previous = label;
    }
  }
});

test("timecode boundaries: second rollover, drop-frame minutes and non-drop 23.976", () => {
  const at = (index: bigint, rate: FrameRate) => timecode(frameUs(index, rate), rate);
  // 29.97 drop frame: ";" separator; frames 00 and 01 are skipped at each minute except every tenth.
  assert.equal(at(0n, NTSC), "00:00:00;00");
  assert.equal(at(29n, NTSC), "00:00:00;29");
  assert.equal(at(30n, NTSC), "00:00:01;00");
  assert.equal(at(59n, NTSC), "00:00:01;29");
  assert.equal(at(60n, NTSC), "00:00:02;00");
  assert.equal(at(89n, NTSC), "00:00:02;29");
  assert.equal(at(1799n, NTSC), "00:00:59;29");
  assert.equal(at(1800n, NTSC), "00:01:00;02");
  assert.equal(at(3597n, NTSC), "00:01:59;29");
  assert.equal(at(3598n, NTSC), "00:02:00;02");
  assert.equal(at(17_981n, NTSC), "00:09:59;29");
  assert.equal(at(17_982n, NTSC), "00:10:00;00");
  assert.equal(at(107_892n, NTSC), "01:00:00;00");
  // The second-boundary instant that QA-UIB3-2 found labelled twice now has one label.
  assert.equal(timecode(1_968_634n, NTSC), "00:00:01;29");
  assert.equal(timecode(2_000_000n, NTSC), "00:00:01;29");
  assert.equal(timecode(2_002_000n, NTSC), "00:00:02;00");
  // 59.94 drop frame drops four labels per minute.
  assert.equal(at(59n, NTSC60), "00:00:00;59");
  assert.equal(at(60n, NTSC60), "00:00:01;00");
  assert.equal(at(3599n, NTSC60), "00:00:59;59");
  assert.equal(at(3600n, NTSC60), "00:01:00;04");
  assert.equal(at(35_964n, NTSC60), "00:10:00;00");
  assert.equal(at(215_784n, NTSC60), "01:00:00;00");
  // 23.976 non-drop: frame field 0..23, ":" separator, labels count frames (not wall-clock).
  assert.equal(at(23n, FILM), "00:00:00:23");
  assert.equal(at(24n, FILM), "00:00:01:00");
  assert.equal(at(1439n, FILM), "00:00:59:23");
  assert.equal(at(1440n, FILM), "00:01:00:00");
  assert.equal(at(86_400n, FILM), "01:00:00:00");
});

test("timecode stays exact above 2^53 microseconds", () => {
  const big = 2n ** 53n + 12_345n;
  for (const rate of [NTSC, FILM, NTSC60, THIRTY]) {
    const index = frameAt(big, rate);
    const label = timecode(big, rate);
    assert.equal(timecode(frameUs(index, rate), rate), label);
    assert.notEqual(timecode(frameUs(index + 1n, rate), rate), label);
    assert.ok(BigInt(label.slice(-2)) < nominalFps(rate), label);
  }
  // 2^53 + 1 µs = 9 007 199 254.740993 s: 2 501 999 h 47 min 34 s, frame 22 at 30/1.
  assert.equal(frameAt(2n ** 53n + 1n, THIRTY), 270_215_977_642n);
  assert.equal(timecode(2n ** 53n + 1n, THIRTY), "2501999:47:34:22");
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
