/** The US-321 fixture and cassette agree with each other and with the code. No service is needed. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { makePodcastFixture, podcastFixture, reelCassette } from "../fixtures/podcast/generate.mjs";
import { readingRequestHash } from "../../tools/render/reel-cassette.mjs";

test("the generated podcast has its declared picture, length and sound", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "podcast-fixture-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, podcastFixture.file);
  makePodcastFixture(file);
  const { streams, format } = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
        { encoding: "utf8" },
      ),
    ),
    video = streams.find((s) => s.codec_type === "video"),
    { width, height, frameRate, durationUs } = podcastFixture;
  assert.deepEqual([video.width, video.height], [width, height]);
  assert.equal(Number(video.nb_frames), (durationUs * frameRate) / 1e6);
  assert.equal(Math.round(Number(format.duration) * 1e6), durationUs);
  assert.ok(streams.some((s) => s.codec_type === "audio"));
});

test("the cassette answers the reading request that the code sends today", () => {
  // After a reviewed change: node tools/render/reel-cassette.mjs --write
  assert.equal(reelCassette.reading.requestSha256, readingRequestHash(reelCassette));
});

test("the cassette scores exactly the sentences of the fixture", () => {
  assert.deepEqual(
    reelCassette.scores.map((score) => score.text),
    podcastFixture.sentences,
  );
});

test("the cassette is synthetic and holds only the declared fields", () => {
  const { provenance, capabilities, configuration, reading, scores } = reelCassette;
  assert.deepEqual(
    [provenance.evidence, provenance.liveProvider, capabilities.provider, capabilities.evidence],
    ["synthetic_replay", null, "replay", "synthetic_replay"],
  );
  // A recording of a provider could bring headers, account data or raw replies along.
  const fields = (value) => Object.keys(value).sort().join();
  assert.equal(
    fields(reelCassette),
    "capabilities,configuration,id,provenance,reading,schemaVersion,scores",
  );
  assert.equal(fields(provenance), "evidence,liveProvider,origin");
  assert.equal(fields(reading), "reply,requestSha256");
  assert.equal(fields(reading.reply), "captions,durationSeconds,framing,platform");
  assert.equal(fields(configuration.creator), "creativity,preferences,request");
  for (const score of scores) assert.equal(fields(score), "clarity,hook,rationale,relevance,text");
});
