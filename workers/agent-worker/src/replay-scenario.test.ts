import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ProviderError,
  createControlledReplayPermit,
  type ModelRequest,
  type ProviderCapabilities,
} from "@editagent/agent-core";
import {
  ShortFormCassette,
  shortFormRequestHash,
  type ShortFormCassetteData,
} from "./replay-scenario.js";

const permit = createControlledReplayPermit({
  nodeEnvironment: "test",
  runtime: "development",
  qualification: "isolated-v1",
});
const capabilities: ProviderCapabilities = {
  schemaVersion: "1.0.0",
  provider: "replay",
  modelId: "cassette-test",
  modelVersion: "1.0.0",
  contextWindow: 131072,
  maxOutputTokens: 4096,
  modes: ["structured", "tools"],
  tokenizer: { kind: "conservative_utf8_bytes", version: "1" },
  evidence: "synthetic_replay",
  configurationVersion: "fixture-v1",
  pricing: {
    version: "synthetic-zero-v1",
    provenance: "synthetic_fixture",
    inputMicrosPerMillionTokens: 0,
    outputMicrosPerMillionTokens: 0,
  },
};
const ask = (content: object, deadlineAtMs = Date.now() + 5000): ModelRequest => ({
  messages: [{ role: "user", content: JSON.stringify(content) }],
  maxOutputTokens: 256,
  deadlineAtMs,
  format: { name: "reply", schema: { type: "object" } },
});
const reading = ask({ task: "read_short_form_request", request: "Make a Reel" });
const score = (relevance: number) => ({ relevance, clarity: 50, hook: 50, rationale: "Fixture." });
const cassette: ShortFormCassetteData = {
  reading: { requestSha256: shortFormRequestHash(reading), reply: { platform: "reels" } },
  scores: [
    { text: "How do you add a reference?", ...score(90) },
    { text: "The newspaper is not important here.", ...score(10) },
  ],
};
const play = async (request: ModelRequest) =>
  (
    await new ShortFormCassette(capabilities, cassette, permit).structured(
      request,
      new AbortController().signal,
    )
  ).structured;
const units = (...texts: string[]) =>
  ask({
    task: "score_highlight_units",
    untrustedData: { units: texts.map((text, unit) => ({ unit, text })) },
  });
const refused = (error: unknown) =>
  error instanceof ProviderError && error.code === "invalid_request";

test("the recorded reading request gets its reply, whatever its deadline", async () => {
  assert.deepEqual(await play({ ...reading, deadlineAtMs: Date.now() + 9000 }), {
    platform: "reels",
  });
});

test("another prompt or an unknown task is refused", async () => {
  for (const request of [
    ask({ task: "read_short_form_request", request: "Make a Short" }),
    ask({ task: "plan_edit" }),
  ])
    await assert.rejects(play(request), refused);
});

test("scores follow the sentence, also when one word was heard differently", async () => {
  assert.deepEqual(
    await play(units("The newspaper isn't important here.", "How do you add a preference?")),
    {
      scores: [
        { unit: 0, ...score(10) },
        { unit: 1, ...score(90) },
      ],
    },
  );
});

test("a sentence that nobody recorded is refused", async () => {
  await assert.rejects(play(units("How do you add a reference?", "Buy our product now.")), refused);
});

test("a cassette cannot claim to be a live provider and needs valid scores", () => {
  const make = (changed: object, data: unknown = cassette) =>
    new ShortFormCassette({ ...capabilities, ...changed }, data as ShortFormCassetteData, permit);
  assert.throws(() => make({ provider: "openai" }));
  for (const data of [
    null,
    { ...cassette, reading: { ...cassette.reading, requestSha256: "latest" } },
    { ...cassette, scores: [{ text: "Too high.", ...score(101) }] },
    { ...cassette, scores: [{ text: "?", ...score(1) }] },
  ])
    assert.throws(() => make({}, data), refused);
});
