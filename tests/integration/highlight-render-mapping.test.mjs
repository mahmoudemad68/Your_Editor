/** US-307: a highlight proposal keeps every kept word whole after the renderer maps it to frames.
 * The real tool makes the commands and the real `mapTimeline` places the clips. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  Timeline,
  Track,
  applyCommand,
  frameRate,
  frameTime,
  segmentHighlightUnits,
} from "../../packages/domain/dist/index.js";
import {
  HIGHLIGHT_TOOL,
  ToolRegistry,
  highlightSource,
  registerHighlightTools,
} from "../../packages/tool-sdk/dist/index.js";
import { mapTimeline } from "../../workers/render-worker/dist/application/timeline-mapping.js";

const id = (n) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [timelineId, project, asset, track, clip, owner] = [1, 2, 3, 4, 5, 6].map(id);
const rates = {
  24: frameRate(24n, 1n),
  25: frameRate(25n, 1n),
  "30000/1001": frameRate(30000n, 1001n),
  30: frameRate(30n, 1n),
  60: frameRate(60n, 1n),
  // Its frames never last a whole number of microseconds within a short run of frames.
  "47/3": frameRate(47n, 3n),
};

/** Mulberry32: the cases are the same in every run. */
function generator(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const integer = (min, max) => min + Math.floor(next() * (max - min + 1));
  return { integer, pick: (values) => values[integer(0, values.length - 1)] };
}
function transcript(sentences) {
  const words = [];
  let at = 0;
  for (const { words: count, wordUs, gapUs, pauseUs } of sentences)
    for (let i = 0; i < count; i++) {
      const last = i === count - 1,
        length = wordUs();
      words.push({
        text: last ? "word." : "word",
        startUs: String(at),
        endUs: String(at + length),
        confidence: null,
      });
      at += length + (last ? pauseUs : gapUs());
    }
  return { words, durationUs: String(at + 1) };
}
/** The edited timeline, or null when the request is refused with a typed reason. */
async function edit({ words, durationUs }, rate, targetUs, scoreOf) {
  const timeline = new Timeline(timelineId, project, "0", {
    composition: { width: 320, height: 180, frameRate: rate, durationUs: BigInt(durationUs) },
    sources: [{ id: asset, kind: "video", durationUs }],
    tracks: [
      new Track(track, timelineId, "video", [
        new Clip(clip, track, "0", durationUs, { sourceId: asset }),
      ]),
    ],
  });
  const evidence = { version: "1.2.0", durationUs, words },
    units = segmentHighlightUnits(highlightSource(timeline, clip, evidence), {
      targetUs: BigInt(targetUs),
      maxUnits: 240,
    });
  if (!units.ok) return null;
  const registry = registerHighlightTools(
      new ToolRegistry(),
      { authorize: async () => undefined, timeline: async () => timeline },
      { read: async () => evidence },
    ),
    { binding } = registry.lookup(HIGHLIGHT_TOOL.name, HIGHLIGHT_TOOL.version);
  let result;
  try {
    result = await binding.tool.start(
      {
        clipId: clip,
        sourceSha256: "a".repeat(64),
        analysisSha256: "b".repeat(64),
        targetDurationUs: String(targetUs),
        maxUnits: 240,
        scores: units.units.map((u) => ({ unit: u.index, ...scoreOf(u.index) })),
      },
      {
        projectId: project,
        callerId: owner,
        resource: { kind: "timeline", id: timelineId },
        executionId: id(100),
        signal: new globalThis.AbortController().signal,
      },
    ).result;
  } catch (error) {
    if (error.code?.startsWith("highlight_")) return null;
    throw error;
  }
  const after = result.output.commands.reduce(
    (t, c) => applyCommand(t, JSON.parse(c)).timeline,
    timeline,
  );
  assert.equal(result.output.durationUs, String(after.composition.durationUs));
  return after;
}
const shownTime = (frame, rate) => frameTime(BigInt(frame), rate);
/** Checks the clips as the renderer shows them and returns how many there are. */
function assertWholeWords(after, words, rate, targetUs) {
  const plan = mapTimeline({
    compositionId: "TimelineV1",
    props: { timeline: after.toSnapshot(), components: [] },
  });
  let frame = 0;
  for (const m of plan.clips) {
    // No blank frame and no overlap between two pieces.
    assert.equal(m.from, frame);
    frame += m.durationInFrames;
    const inPoint = BigInt(m.clip.inPoint),
      outPoint = BigInt(m.clip.outPoint),
      firstUs = inPoint + shownTime(m.from, rate) - BigInt(m.clip.timelineStartUs),
      lastUs = firstUs + shownTime(frame, rate) - shownTime(m.from, rate),
      touched = words.filter((w) => BigInt(w.startUs) < outPoint && BigInt(w.endUs) > inPoint);
    assert.ok(touched.length > 0);
    // The cut itself is never inside a word.
    assert.ok(BigInt(touched[0].startUs) >= inPoint && BigInt(touched.at(-1).endUs) <= outPoint);
    // What the renderer plays starts before the first kept word and ends after the last one.
    assert.ok(firstUs <= BigInt(touched[0].startUs), `opening word loses ${firstUs - inPoint} us`);
    assert.ok(lastUs >= BigInt(touched.at(-1).endUs), "closing word is cut");
    assert.ok(
      Math.abs(
        (m.sourceOffsetFrames * 1e6 * Number(rate.denominator)) / Number(rate.numerator) -
          Number(firstUs),
      ) < 0.01,
    );
  }
  assert.equal(frame, plan.timing.durationInFrames);
  const totalUs = Number(after.composition.durationUs);
  assert.ok(Math.abs(totalUs - targetUs) <= targetUs / 10, `${totalUs} for ${targetUs}`);
  return plan.clips.length;
}

test("contiguous 301 ms words at 25 fps keep the start of every opening word", async () => {
  const speech = transcript(
    Array.from({ length: 12 }, () => ({
      words: 9,
      wordUs: () => 301_000,
      gapUs: () => 0,
      pauseUs: 0,
    })),
  );
  const after = await edit(speech, rates[25], 11_000_000, (unit) => ({
    relevance: unit % 2 ? 90 : 5,
    clarity: 50,
    hook: unit === 1 ? 90 : 10,
  }));
  assert.ok(after);
  assert.equal(assertWholeWords(after, speech.words, rates[25], 11_000_000), 4);
});

for (const [name, rate] of Object.entries(rates))
  test(`every kept word is whole after frame mapping at ${name} fps`, async () => {
    const random = generator(307);
    let edits = 0,
      pieces = 0,
      offGrid = 0;
    for (let n = 0; n < 60; n++) {
      const gaps = random.pick([[0], [0, 1, 7_000], [0, 20_000, 45_000, 90_000]]),
        sentences = Array.from({ length: random.integer(8, 40) }, () => ({
          words: random.integer(1, 14),
          wordUs: () => random.integer(60_000, 700_000),
          gapUs: () => random.pick(gaps),
          pauseUs: random.pick([0, 0, 1, 16_667, 33_333, 250_000, 1_500_000]),
        }));
      const speech = transcript(sentences),
        targetUs = random.integer(3_000_000, 40_000_000),
        after = await edit(speech, rate, targetUs, () => ({
          relevance: random.integer(0, 100),
          clarity: random.integer(0, 100),
          hook: random.integer(0, 100),
        }));
      if (!after) continue;
      edits++;
      pieces += assertWholeWords(after, speech.words, rate, targetUs);
      offGrid += after.tracks[0].clips.filter(
        (c) => shownTime(mapFrame(c.timelineEndUs, rate), rate) !== c.timelineEndUs,
      ).length;
    }
    // Enough cases, and enough pieces that no whole number of frames can fill.
    assert.ok(edits > 25 && pieces > 80 && offGrid > 10, `${edits}/${pieces}/${offGrid}`);
  });
/** Nearest frame. */
function mapFrame(time, { numerator, denominator }) {
  return (time * numerator + 500_000n * denominator) / (1_000_000n * denominator);
}
