/** QA-PRELLM-R3-1: what a call used counts, however useless its answer is. The real loop runs with the
 * real HTTP adapters against a server on the loopback interface. Usage and prices are synthetic, and
 * no provider is called. */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import type { ModelAuditV1 } from "@editagent/schemas";
import { owner, persisted, project, type Options, type Saved } from "./fixtures/loop-world.test.js";
import { reel, shortForm, shortFormConfiguration } from "./fixtures/short-form-world.test.js";
import { StyleMemory } from "./fixtures/style-memory.test.js";
import {
  AnthropicProvider,
  OpenAICompatibleProvider,
  type ProviderTransportPolicy,
} from "./provider-http.js";
import {
  ProviderBudget,
  ProviderError,
  requestHash,
  type LanguageModel,
  type ModelRequest,
  type ProviderCapabilities,
} from "./provider.js";

type Vendor = "anthropic" | "openai-compatible";
const vendors: readonly Vendor[] = ["anthropic", "openai-compatible"];
type Json = Record<string, unknown>;
/** The body that the server sends next: an object as JSON, or a text or bytes as they are. */
let next: unknown = null,
  served = 0,
  server: Server,
  endpoint = "";
before(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      served++;
      res.setHeader("content-type", "application/json");
      res.end(typeof next === "string" || Buffer.isBuffer(next) ? next : JSON.stringify(next));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  endpoint = `http://127.0.0.1:${address.port}/v1`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const capabilities = (provider: Vendor): ProviderCapabilities => ({
  schemaVersion: "1.0.0",
  provider,
  modelId: "qualification-model",
  modelVersion: "offline-1",
  contextWindow: 131_072,
  maxOutputTokens: 4096,
  modes: ["structured", "tools"],
  tokenizer: { kind: "conservative_utf8_bytes", version: "1" },
  evidence: "offline_http_fixture",
  configurationVersion: "test-1",
  // One micro for each output token, so a call reserves the price of 3 x 1024 of them.
  pricing: {
    version: "synthetic-1",
    provenance: "synthetic_fixture",
    inputMicrosPerMillionTokens: 0,
    outputMicrosPerMillionTokens: 1_000_000,
  },
});
const reservedCost = 3 * 1024;
const adapter = (vendor: Vendor): LanguageModel => {
  const policy: ProviderTransportPolicy = {
      endpoint,
      allowedOrigins: [new URL(endpoint).origin],
      allowedAddresses: ["127.0.0.1"],
      secret: () => randomBytes(20).toString("hex"),
      timeoutMs: 5000,
      maxAttempts: 3,
      minIntervalMs: 0,
      maxResponseBytes: 65536,
    },
    budget = new ProviderBudget({ tokens: 10_000_000, costMicros: 10_000_000, calls: 32 });
  return vendor === "anthropic"
    ? new AnthropicProvider(capabilities(vendor), policy, budget)
    : new OpenAICompatibleProvider(capabilities(vendor), policy, budget);
};
interface Usage {
  readonly input: unknown;
  readonly output: unknown;
}
const usageOf = (vendor: Vendor, { input, output }: Usage) =>
  vendor === "anthropic"
    ? { input_tokens: input, output_tokens: output }
    : { prompt_tokens: input, completion_tokens: output };
/** A correct answer of the vendor to a structured request. */
const valid = (vendor: Vendor, request: ModelRequest, value: unknown, usage: Usage): Json =>
  vendor === "anthropic"
    ? {
        id: "offline-response",
        type: "message",
        role: "assistant",
        model: "qualification-model",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "call-1", name: request.format!.name, input: value }],
        usage: usageOf(vendor, usage),
      }
    : {
        id: "offline-response",
        object: "chat.completion",
        model: "qualification-model",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }],
        usage: usageOf(vendor, usage),
      };
const choice = (finish_reason: string, message: Json) => ({
  choices: [{ finish_reason, message }],
});
const calling = (name: string) => ({
  tool_calls: [{ id: "call-1", type: "function", function: { name, arguments: "{}" } }],
});
/** What each vendor sends when its answer is of no use, and the failure that is stored for it. */
const useless: Record<string, { failure: string; body: Record<Vendor, Json> }> = {
  truncated: {
    failure: "truncated",
    body: {
      anthropic: {
        stop_reason: "max_tokens",
        // The numbers in the text are no usage.
        content: [{ type: "text", text: '{"usage":{"input_tokens":1,"output_tokens":1}' }],
      },
      "openai-compatible": choice("length", { content: '{"platform":"ree' }),
    },
  },
  "wrong tool": {
    failure: "invalid_response",
    body: {
      anthropic: { content: [{ type: "tool_use", id: "call-1", name: "other", input: reel }] },
      "openai-compatible": choice("tool_calls", { content: null, ...calling("other") }),
    },
  },
  malformed: {
    failure: "invalid_response",
    body: {
      anthropic: { content: "not a list of blocks" },
      "openai-compatible": choice("stop", { content: '{"platform":' }),
    },
  },
  "unknown finish reason": {
    failure: "invalid_response",
    body: {
      anthropic: { stop_reason: "other" },
      "openai-compatible": choice("other", { content: JSON.stringify(reel) }),
    },
  },
  "rejected by the planner": {
    failure: "invalid_response",
    body: {
      anthropic: {
        content: [
          { type: "tool_use", id: "call-1", name: "short_form_reading_v1", input: { a: 1 } },
        ],
      },
      "openai-compatible": choice("stop", { content: '{"a":1}' }),
    },
  },
};
const small: Usage = { input: 1, output: 1 };
const memoryOf = async () => {
  const memory = new StyleMemory();
  await memory.settings(project, owner, { aspectRatio: "9:16" });
  return memory;
};
/** A run of three calls. `first` changes the body of its first answer. */
const runOf = (
  vendor: Vendor,
  first: (body: Json, request: ModelRequest) => unknown,
  options: Options,
  saved: Saved,
) => {
  const model = adapter(vendor);
  return shortForm(
    {
      config: {
        limits: {
          ...shortFormConfiguration.limits,
          maxIterations: 3,
          reservedCostMicros: 1_000_000,
        },
      },
    },
    {
      ...options,
      provider: {
        capabilities: model.capabilities,
        structured: (request, scripted, signal) => {
          const body = valid(vendor, request, scripted, small);
          next = saved.calls.length === 1 ? first(body, request) : body;
          return model.structured(request, signal);
        },
      },
    },
    saved,
  );
};
const ledger = (calls: readonly ModelAuditV1[]) =>
  calls.map(({ callId: _callId, receipt, ...audit }) => ({
    ...audit,
    receipt: receipt && { ...receipt, durationMs: 0 },
  }));
const untouched = { stepIntents: 0, commits: 0, renders: 0 };
/** The run stops after its first call, live and after two lost workers, and leaves the same record. */
const stopsAtOnce = async (
  vendor: Vendor,
  first: (body: Json) => unknown,
  stop: string,
  check: (call: ModelAuditV1) => void,
) => {
  const memory = await memoryOf(),
    before = served,
    control = runOf(vendor, first, { memory }, persisted());
  await control.start();
  assert.deepEqual(control.outcome(), { state: "Failed", planningStop: stop });
  assert.deepEqual([control.requests.length, served - before], [1, 1]);
  const [call] = control.saved.calls;
  check(call!);
  assert.equal(control.saved.calls.length, 1);

  const saved = { ...persisted(), deadline: control.saved.deadline },
    lost = runOf(vendor, first, { memory, diesAfterCalls: 1 }, saved);
  await assert.rejects(lost.start(), { code: "fenced" });
  assert.deepEqual(ledger(saved.calls), ledger(control.saved.calls));
  for (const death of [{ diesBeforeStop: true }, {}]) {
    const w = runOf(vendor, first, { memory, ...death }, saved);
    if ("diesBeforeStop" in death) await assert.rejects(w.start(), { code: "fenced" });
    else {
      await w.start();
      assert.deepEqual(w.outcome(), control.outcome());
    }
    assert.equal(w.requests.length, 0);
    assert.deepEqual(w.effects, untouched);
  }
  for (const s of [control.saved, saved]) {
    assert.deepEqual(ledger(s.calls), ledger(control.saved.calls));
    assert.equal(s.results.size, 0);
    assert.equal(s.feedbackEvents, 0);
    assert.equal(s.plan, null);
  }
  assert.deepEqual(control.effects, untouched);
  // Only the row that the test wrote itself.
  assert.equal(memory.rows.length, 1);
};

for (const vendor of vendors)
  test(`QA-PRELLM-R3-1: ${vendor}: a useless answer above its reservation stops the run`, async (t) => {
    // The reservation of the first call, which every run here has.
    const learn = runOf(vendor, (body) => body, { diesAfterCalls: 1 }, persisted());
    await assert.rejects(learn.start(), { code: "fenced" });
    const { tokens, costMicros } = learn.saved.calls[0]!.reservation;
    assert.equal(costMicros, reservedCost);
    const above: [string, Usage, string][] = [
      ["tokens and cost", { input: 1, output: 1_000_000 }, "TOKEN_BUDGET"],
      ["tokens alone", { input: tokens, output: 1 }, "TOKEN_BUDGET"],
      ["cost alone, as reported by QA", { input: 1, output: 4000 }, "COST_BUDGET"],
      ["one micro", { input: 1, output: reservedCost + 1 }, "COST_BUDGET"],
    ];
    for (const [kind, { failure, body }] of Object.entries(useless)) {
      const full = kind === "truncated" || kind === "wrong tool";
      for (const [name, usage, stop] of full ? above : above.slice(0, 1))
        await t.test(`${kind}, ${name}`, () =>
          stopsAtOnce(
            vendor,
            (honest) => ({ ...honest, ...body[vendor], usage: usageOf(vendor, usage) }),
            stop,
            (call) => {
              assert.deepEqual(
                [call.outcome, call.failure, call.budgetStop],
                ["failed", failure, stop],
              );
              assert.equal(call.receipt!.usage.inputTokens, usage.input);
              assert.equal(call.receipt!.usage.outputTokens, usage.output);
              assert.equal(call.receipt!.requestSha256, call.requestSha256);
            },
          ),
        );
      for (const [name, usage] of full
        ? ([
            ["exactly the reservation", { input: tokens - reservedCost, output: reservedCost }],
          ] as const)
        : ([["below it", small]] as const))
        await t.test(`${kind}, ${name}: one repair`, async () => {
          const first = (honest: Json) => ({
              ...honest,
              ...body[vendor],
              usage: usageOf(vendor, usage),
            }),
            control = runOf(vendor, first, {}, persisted());
          await control.start();
          assert.deepEqual(control.outcome(), { state: "Completed", planningStop: null });
          assert.equal(control.saved.feedbackEvents, 1);
          assert.equal(control.requests.length, 3);
          assert.match(control.requests[1]!.messages.at(-1)!.content, /reading_validation_failed/);
          const [call] = control.saved.calls;
          assert.deepEqual([call!.failure, call!.budgetStop], [failure, undefined]);
          assert.equal(call!.receipt!.usage.outputTokens, usage.output);

          const saved = { ...persisted(), deadline: control.saved.deadline },
            lost = runOf(vendor, first, { diesAfterCalls: 1 }, saved);
          await assert.rejects(lost.start(), { code: "fenced" });
          assert.equal(saved.feedbackEvents, 1);
          const w = runOf(vendor, first, {}, saved);
          await w.start();
          assert.deepEqual(w.outcome(), control.outcome());
          assert.equal(w.requests.length, 2);
          assert.equal(saved.feedbackEvents, 1);
          assert.deepEqual(ledger(saved.calls), ledger(control.saved.calls));
        });
    }
    // A refusal keeps its meaning only while it is within the reservation.
    const refusal = {
      anthropic: { stop_reason: "refusal", content: [] },
      "openai-compatible": choice("content_filter", { content: null }),
    }[vendor];
    for (const [usage, stop] of [
      [{ input: 1, output: 1_000_000 }, "TOKEN_BUDGET"],
      [small, "PROVIDER_REFUSED"],
    ] as const)
      await t.test(`refused, ${stop}`, () =>
        stopsAtOnce(
          vendor,
          (honest) => ({ ...honest, ...refusal, usage: usageOf(vendor, usage) }),
          stop,
          (call) => {
            assert.equal(call.failure, "refused");
            assert.equal(call.receipt!.usage.outputTokens, usage.output);
          },
        ),
      );
  });

for (const vendor of vendors)
  test(`QA-PRELLM-R3-1: ${vendor}: a failure whose usage cannot be checked ends the run`, async (t) => {
    const truncated = (honest: Json, change: Json = {}) => ({
      ...honest,
      ...useless.truncated!.body[vendor],
      ...change,
    });
    const bodies: Record<string, (honest: Json) => unknown> = {
      "no usage": (b) => {
        const { usage: _usage, ...rest } = truncated(b);
        return rest;
      },
      "an empty usage": (b) => truncated(b, { usage: {} }),
      "no usage and a reply that the planner rejects": (b) => {
        const { usage: _usage, ...rest } = b;
        return { ...rest, ...useless["rejected by the planner"]!.body[vendor] };
      },
      "usage that is no object": (b) => truncated(b, { usage: [1, 1] }),
      "one counter": (b) =>
        truncated(b, { usage: usageOf(vendor, { input: 1, output: undefined }) }),
      ...Object.fromEntries(
        ["1", -1, 1.5, 10_000_001, null, true].map((n) => [
          `the counter ${JSON.stringify(n)}`,
          (b: Json) => truncated(b, { usage: usageOf(vendor, { input: 1, output: n }) }),
        ]),
      ),
      "another model": (b) =>
        truncated(b, {
          model: "other-model",
          usage: usageOf(vendor, { input: 1, output: 1_000_000 }),
        }),
      "another envelope": (b) =>
        truncated(b, vendor === "anthropic" ? { type: "error" } : { object: "error" }),
      "an answer that is no object": () => [1],
      "an answer that is no JSON": () => '{"usage":',
      "an answer above the byte limit": (b) => truncated(b, { padding: "x".repeat(70_000) }),
    };
    if (vendor === "anthropic")
      bodies["an invalid cache counter"] = (b) =>
        truncated(b, {
          usage: { input_tokens: 1, cache_read_input_tokens: "7", output_tokens: 1 },
        });
    for (const [name, body] of Object.entries(bodies))
      await t.test(name, () =>
        stopsAtOnce(vendor, body, "PROVIDER_INVALID_RESPONSE", (call) => {
          assert.equal(call.outcome, "failed");
          assert.match(call.failure!, /^(truncated|invalid_response)$/);
          // The reservation is the charge. No usage is made up, and no overrun is claimed.
          assert.ok(!("budgetStop" in call));
          assert.ok(call.reservation.tokens > 0 && call.reservation.costMicros === reservedCost);
          if (call.receipt)
            assert.deepEqual(
              [
                call.receipt.usage.source,
                call.receipt.usage.inputTokens,
                call.receipt.usage.outputTokens,
              ],
              ["unavailable", null, null],
            );
        }),
      );
  });

for (const vendor of vendors)
  test(`QA-PRELLM-R3-1: ${vendor}: an error of the adapter carries the receipt of its answer`, async () => {
    const shape = { type: "object", additionalProperties: false, properties: {} },
      request = (mode: "structured" | "tools"): ModelRequest => ({
        messages: [{ role: "user", content: "offline" }],
        maxOutputTokens: 128,
        deadlineAtMs: Date.now() + 30_000,
        ...(mode === "tools"
          ? { tools: [{ name: "trim_video", inputSchema: shape }] }
          : { format: { name: "short_form_reading", schema: shape } }),
      }),
      model = adapter(vendor),
      fails = async (mode: "structured" | "tools", change: Json, signal?: AbortSignal) => {
        const r = request(mode);
        next = {
          ...valid(vendor, request("structured"), {}, { input: 7, output: 9 }),
          ...change,
        };
        try {
          await model[mode](r, signal ?? new AbortController().signal);
        } catch (error) {
          assert(error instanceof ProviderError);
          return { r, error };
        }
        assert.fail("the answer is of no use");
      };
    const tool = (names: readonly string[], input: unknown = {}, args = "{}") =>
      vendor === "anthropic"
        ? {
            content: names.map((name, i) => ({ type: "tool_use", id: `call-${i}`, name, input })),
          }
        : choice("tool_calls", {
            content: null,
            tool_calls: names.map((name, i) => ({
              id: `call-${i}`,
              type: "function",
              function: { name, arguments: args },
            })),
          });
    for (const change of [
      tool(["drop_table"]),
      tool([]),
      tool(["trim_video", "trim_video"]),
      ...(vendor === "anthropic" ? [] : [tool(["trim_video"], {}, "{not json")]),
    ]) {
      const { r, error } = await fails("tools", change);
      assert.equal(error.code, "invalid_response");
      const receipt = error.receipt!;
      assert.equal(receipt.requestSha256, requestHash("tools", r));
      assert.equal(receipt.mode, "tools");
      assert.deepEqual([receipt.usage.inputTokens, receipt.usage.outputTokens], [7, 9]);
      assert.match(receipt.requestIdSha256!, /^[a-f0-9]{64}$/);
      assert.equal(Object.isFrozen(receipt) && Object.isFrozen(receipt.usage), true);
      // Nothing of the answer itself is in the error.
      assert.ok(!JSON.stringify(error).includes("drop_table"));
      assert.equal(error.message, "invalid_response");
    }
    // An answer without an id proves its usage as well. An id that is no text proves nothing.
    assert.equal((await fails("tools", { ...tool([]), id: undefined })).error.receipt!.attempts, 1);
    assert.equal((await fails("tools", { ...tool([]), id: 5 })).error.receipt, null);
    if (vendor === "anthropic") {
      const { error } = await fails("structured", {
        ...useless.truncated!.body.anthropic,
        usage: {
          input_tokens: 1,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 4,
          output_tokens: 8,
        },
      });
      assert.equal(error.code, "truncated");
      assert.equal(error.receipt!.usage.inputTokens, 7);
    }
    assert.equal((await fails("tools", {}, AbortSignal.abort())).error.receipt, null);
  });

for (const vendor of vendors)
  test(`QA-PRELLM-R4-1: ${vendor}: content that is no canonical JSON does not hide its usage`, async (t) => {
    const reported: Usage = { input: 10, output: 4000 },
      /** The honest answer of the vendor with this JSON text as its generated value. */
      generated = (honest: Json, json: string, usage: Usage) => {
        const mark = "generated-value",
          body: Json = {
            ...honest,
            usage: usageOf(vendor, usage),
            ...(vendor === "anthropic"
              ? { content: [{ ...(honest.content as Json[])[0], input: mark }] }
              : choice("stop", { content: mark })),
          };
        return JSON.stringify(body).replace(JSON.stringify(mark), () =>
          vendor === "anthropic" ? json : JSON.stringify(json),
        );
      },
      reading = (duration: string, more = "") =>
        `{"platform":"reels","durationSeconds":${duration},"captions":true,"framing":"fill"${more}}`,
      values: Record<string, (honest: Json, usage: Usage) => string | Buffer> = {
        "a duration outside the safe range, as reported by QA": (b, u) =>
          generated(b, reading("9007199254740993"), u),
        "a number that is no finite one": (b, u) => generated(b, reading("1e999"), u),
        "a forbidden property": (b, u) => generated(b, reading("45", ',"__proto__":{"a":1}'), u),
        "more levels than the limit": (b, u) => generated(b, "[".repeat(40) + "]".repeat(40), u),
        "half of a surrogate pair": (b, u) => generated(b, reading("45", ',"x":"\\ud800"'), u),
        "a byte that is no UTF-8": (b, u) => {
          const [before, after] = generated(b, reading("45", ',"x":"BYTE"'), u).split("BYTE");
          return Buffer.concat([Buffer.from(before!), Buffer.from([0xff]), Buffer.from(after!)]);
        },
      };
    for (const [name, value] of Object.entries(values)) {
      await t.test(`${name}: above the reservation`, () =>
        stopsAtOnce(
          vendor,
          (honest) => value(honest, reported),
          "COST_BUDGET",
          (call) => {
            assert.deepEqual(
              [call.outcome, call.failure, call.budgetStop, call.reservation.costMicros],
              ["failed", "invalid_response", "COST_BUDGET", 3072],
            );
            const { usage, requestSha256, requestIdSha256 } = call.receipt!;
            assert.deepEqual([usage.inputTokens, usage.outputTokens], [10, 4000]);
            assert.equal(requestSha256, call.requestSha256);
            assert.match(requestIdSha256!, /^[a-f0-9]{64}$/);
          },
        ),
      );
      await t.test(`${name}: tokens come first`, () =>
        stopsAtOnce(
          vendor,
          (honest) => value(honest, { input: 1, output: 1_000_000 }),
          "TOKEN_BUDGET",
          (call) => assert.equal(call.receipt!.usage.outputTokens, 1_000_000),
        ),
      );
      await t.test(`${name}: within the reservation it is repaired once`, async () => {
        const w = runOf(vendor, (honest) => value(honest, small), {}, persisted());
        await w.start();
        assert.deepEqual(w.outcome(), { state: "Completed", planningStop: null });
        assert.deepEqual([w.requests.length, w.saved.feedbackEvents], [3, 1]);
        assert.equal(w.saved.calls[0]!.failure, "invalid_response");
        assert.equal(w.saved.calls[0]!.receipt!.usage.outputTokens, 1);
      });
    }
    // Only a proven identity and proven counters make a receipt, whatever the content is.
    for (const [name, change] of [
      ["another model", { model: "other-model" }],
      ["an unsafe counter", { usage: usageOf(vendor, { input: 10, output: 2 ** 60 }) }],
    ] as const)
      await t.test(name, () =>
        stopsAtOnce(
          vendor,
          (honest) => ({
            ...(JSON.parse(generated(honest, reading("9007199254740993"), reported)) as Json),
            ...change,
          }),
          "PROVIDER_INVALID_RESPONSE",
          (call) => assert.deepEqual([call.receipt, call.budgetStop], [null, undefined]),
        ),
      );
  });
