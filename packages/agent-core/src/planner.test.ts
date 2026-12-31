/** The configured Claude planner. Every request goes to a server on the loopback interface, or is
 * refused before a connection. No provider is called, and usage in a reply is made up by the test. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { PLANNER_MODELS, parsePlannerSettings, type PlannerSettings } from "@editagent/shared";
import {
  LoopConfigurationSchema,
  editPlanJsonSchema,
  editPlanV1_2JsonSchema,
  highlightPlanJsonSchema,
  highlightScoresJsonSchema,
  revisionReadingJsonSchema,
  shortFormReadingJsonSchema,
} from "@editagent/schemas";
import { contentHash } from "@editagent/tool-sdk";
import { persisted, world, type Options } from "./fixtures/loop-world.test.js";
import { reel, shortForm, targetOf } from "./fixtures/short-form-world.test.js";
import {
  PLANNER_ENDPOINT,
  PLANNER_TRANSPORT,
  configuredPlanner,
  offlinePlanner,
  plannerModel,
  plannerPricing,
} from "./planner.js";
import * as agentCore from "./index.js";
import { claudeOutputSchema } from "./provider-http.js";
import {
  ProviderError,
  estimateRequest,
  usagePrice,
  type LanguageModel,
  type ModelRequest,
} from "./provider.js";
import {
  assertControlledReplayPermit,
  createControlledReplayPermit,
  loopPermitProfile,
} from "./qualification.js";
import { revisionConfiguration } from "./revision.js";
import { withRunTarget } from "./run-target.js";
import { targetedConfiguration } from "./short-form.js";

const settings = parsePlannerSettings("test", { EDITAGENT_PLANNER_PROVIDER: "anthropic" })!,
  replay = createControlledReplayPermit({
    nodeEnvironment: "test",
    runtime: "development",
    qualification: "isolated-v1",
  }),
  key = randomBytes(24).toString("hex");
type Json = Record<string, unknown>;
interface Served {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Json;
}
let served: Served[] = [],
  respond: (res: ServerResponse, request: Served) => void,
  endpoint = "";
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const request = {
      path: req.url!,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()) as Json,
    };
    served.push(request);
    respond(res, request);
  });
});
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
const loopback = () => ({
  endpoint,
  allowedOrigins: [new URL(endpoint).origin],
  allowedAddresses: ["127.0.0.1"],
});
const model = (change: Partial<PlannerSettings> = {}): LanguageModel =>
  plannerModel(offlinePlanner({ ...settings, ...change }, replay), () => key, loopback());
const message = (content: unknown[], usage: Json, change: Json = {}) => ({
  id: "msg_loopback",
  type: "message",
  role: "assistant",
  model: settings.model,
  stop_reason: "end_turn",
  stop_sequence: null,
  content,
  usage,
  ...change,
});
const reply = (value: unknown, usage: Json = { input_tokens: 100, output_tokens: 20 }) =>
  JSON.stringify(message([{ type: "text", text: JSON.stringify(value) }], usage));
const json = (body: string) => (res: ServerResponse) => {
  res.setHeader("content-type", "application/json");
  res.end(body);
};
const request = (deadlineMs = 20_000): ModelRequest => ({
  messages: [
    { role: "system", content: "Read the request." },
    { role: "user", content: "أزل الجزء عن الأسعار" },
  ],
  maxOutputTokens: 256,
  deadlineAtMs: Date.now() + deadlineMs,
  format: { name: "revision_reading_v1", schema: revisionReadingJsonSchema },
});
const signal = new AbortController().signal;

test("the planner has one endpoint, the listed models and a dated price for each of them", () => {
  assert.equal(PLANNER_ENDPOINT.endpoint, "https://api.anthropic.com/v1");
  assert.deepEqual(PLANNER_ENDPOINT.allowedOrigins, ["https://api.anthropic.com"]);
  assert.deepEqual([...PLANNER_MODELS], ["claude-sonnet-5-5"]);
  assert.deepEqual(Object.keys(plannerPricing), [...PLANNER_MODELS]);
  const { capabilities } = configuredPlanner(settings),
    usage = {
      source: "provider_reported",
      actualCostMicros: null,
      tokenAccounting: "native_input_and_cache_sum",
    } as const;
  // 2 and 10 dollars for a million tokens, and 0.10 and 2.50 for those of a cache.
  for (const [tokens, micros] of [
    [{ inputTokens: 1_000_000, outputTokens: 0 }, 2_000_000],
    [{ inputTokens: 0, outputTokens: 1_000_000 }, 10_000_000],
    [{ inputTokens: 1_000_000, outputTokens: 0, cacheReadInputTokens: 1_000_000 }, 100_000],
    [{ inputTokens: 1_000_000, outputTokens: 0, cacheWriteInputTokens: 1_000_000 }, 2_500_000],
    // Never less than the price: a part of a micro-dollar counts as one.
    [{ inputTokens: 1, outputTokens: 0 }, 2],
    [{ inputTokens: 1, outputTokens: 0, cacheReadInputTokens: 1 }, 1],
  ] as const)
    assert.equal(usagePrice(capabilities, { ...usage, ...tokens }), micros);
});

test("a profile names the model and its price, and a permit holds for that profile only", () => {
  const planner = configuredPlanner(settings);
  assert.equal(planner.profileSha256, contentHash(planner.capabilities));
  assert.equal(planner.capabilities.evidence, "operator_declared_unqualified");
  assert.equal(loopPermitProfile(planner.permit), planner.profileSha256);
  // The API and the worker each build it, and other limits are no other profile.
  assert.equal(
    configuredPlanner({ ...settings, maxCostMicrosPerRun: 1 }).profileSha256,
    planner.profileSha256,
  );
  const offline = offlinePlanner(settings, replay);
  assert.notEqual(offline.profileSha256, planner.profileSha256);
  // Neither permit stands for the other, and none can be written by hand.
  assert.throws(() => assertControlledReplayPermit(planner.permit), { code: "forbidden" });
  assert.throws(() => offlinePlanner(settings, planner.permit as never), { code: "forbidden" });
  assert.throws(() => loopPermitProfile({ ...planner.permit }), { code: "forbidden" });
  assert.throws(() => loopPermitProfile(undefined), { code: "forbidden" });
  assert.equal(loopPermitProfile(replay), null);
  assert.equal("issueConfiguredPlannerPermit" in agentCore, false);
});

test("a configured planner asks for the address of the provider only, and refuses any other", async (t) => {
  let secretReads = 0;
  const hosts: string[] = [];
  let addresses: { address: string; family: number }[] = [];
  t.mock.method(dns, "lookup", async (host: string) => {
    hosts.push(host);
    return addresses;
  });
  const production = () =>
    // A transport of a test is ignored: this planner is no offline one.
    plannerModel(configuredPlanner(settings), () => (secretReads++, key), loopback());
  served = [];
  for (const address of ["127.0.0.1", "10.0.0.1", "160.79.106.1", "169.254.169.254", "::1"]) {
    addresses = [
      { address: "160.79.104.10", family: 4 },
      { address, family: address.includes(":") ? 6 : 4 },
    ];
    await assert.rejects(production().structured(request(), signal), { code: "endpoint_denied" });
  }
  assert.deepEqual([...new Set(hosts)], ["api.anthropic.com"]);
  assert.deepEqual([secretReads, served.length], [0, 0]);
  // And no offline planner has the endpoint of the provider.
  for (const transport of [undefined, PLANNER_ENDPOINT])
    assert.throws(() => plannerModel(offlinePlanner(settings, replay), () => key, transport), {
      code: "endpoint_denied",
    });
});

test("a request has the fields that the model accepts, and a reply is counted as it says", async () => {
  served = [];
  respond = (res) =>
    json(
      JSON.stringify(
        message(
          [
            { type: "thinking", thinking: "", signature: "loopback" },
            { type: "text", text: '{"a":1}' },
          ],
          {
            input_tokens: 100,
            cache_read_input_tokens: 40,
            cache_creation_input_tokens: 10,
            output_tokens: 20,
          },
        ),
      ),
    )(res);
  const planner = model(),
    answer = await planner.structured(request(), signal);
  assert.deepEqual(answer.structured, { a: 1 });
  const [{ path, headers, body }] = served as [Served];
  assert.equal(path, "/v1/messages");
  assert.equal(headers["x-api-key"], key);
  assert.equal(headers["anthropic-version"], "2023-06-01");
  assert.equal(headers.authorization, undefined);
  assert.deepEqual(Object.keys(body).sort(), [
    "max_tokens",
    "messages",
    "model",
    "output_config",
    "system",
    "thinking",
  ]);
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.max_tokens, 256);
  assert.deepEqual(body.thinking, { type: "between_tools" });
  const output = body.output_config as { effort: string; format: Json };
  assert.equal(output.effort, "medium");
  assert.deepEqual(output.format, {
    type: "json_schema",
    schema: claudeOutputSchema(revisionReadingJsonSchema),
  });
  assert.equal(JSON.stringify(body).includes(key), false);

  const { usage, pricingVersion, evidence } = answer.receipt;
  assert.deepEqual(
    [usage.inputTokens, usage.cacheReadInputTokens, usage.cacheWriteInputTokens],
    [150, 40, 10],
  );
  assert.deepEqual(
    [pricingVersion, evidence],
    ["anthropic-list-2026-12-30", "offline_http_fixture"],
  );
  // 100 x 2 + 40 x 0.1 + 10 x 2.5 + 20 x 10 micro-dollars.
  assert.equal(usagePrice(planner.capabilities, usage), 429);
  assert.equal(JSON.stringify(answer).includes(key), false);

  // Usage that the provider does not send stays unknown.
  respond = json(JSON.stringify(message([{ type: "text", text: "{}" }], {}, { usage: undefined })));
  const unknown = await model().structured(request(), signal);
  assert.deepEqual(
    [unknown.receipt.usage.source, unknown.receipt.usage.inputTokens],
    ["unavailable", null],
  );
});

test("the bounds of the adapter hold for the planner, and no error holds the key", async (t) => {
  const redirected: string[] = [],
    elsewhere = createServer((req, res) => {
      redirected.push(req.url!);
      res.end("{}");
    });
  await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
  t.after(() => elsewhere.close());
  const target = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}/v1/messages`,
    status =
      (code: number, headers: Record<string, string> = {}) =>
      (res: ServerResponse) => {
        res.writeHead(code, headers);
        // An error body may repeat what was sent.
        res.end(JSON.stringify({ type: "error", error: { message: key } }));
      };
  for (const [name, answer, code, calls] of [
    ["a redirect", status(307, { location: target }), "invalid_request", 1],
    ["a permanent redirect", status(308, { location: target }), "invalid_request", 1],
    ["a refused key", status(401), "authentication", 1],
    ["an invalid request", status(400), "invalid_request", 1],
    ["too many requests", status(429, { "retry-after": "0" }), "rate_limited", 3],
    ["a long wait", status(429, { "retry-after": "61" }), "rate_limited", 1],
    ["an error of the server", status(500), "unavailable", 1],
    ["an outage", status(503, { "retry-after": "0" }), "unavailable", 3],
    ["an overloaded server", status(529), "unavailable", 1],
    [
      "a reply above the byte limit",
      json(JSON.stringify({ padding: "x".repeat(PLANNER_TRANSPORT.maxResponseBytes) })),
      "invalid_response",
      1,
    ],
    [
      "a reply that is cut",
      json(JSON.stringify(message([], {}, { stop_reason: "max_tokens" }))),
      "truncated",
      1,
    ],
    ["a refusal", json(JSON.stringify(message([], {}, { stop_reason: "refusal" }))), "refused", 1],
    [
      "another model",
      json(JSON.stringify(message([], {}, { model: "claude-opus-5-5" }))),
      "invalid_response",
      1,
    ],
  ] as const)
    await t.test(name, async () => {
      served = [];
      respond = answer;
      await assert.rejects(model().structured(request(), signal), (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, code);
        assert.equal(JSON.stringify([error, error.message, error.stack]).includes(key), false);
        return true;
      });
      assert.equal(served.length, calls);
    });
  assert.deepEqual(redirected, []);
  await t.test("silence until the deadline", async () => {
    served = [];
    respond = () => undefined;
    await assert.rejects(model().structured(request(300), signal), { code: "timeout" });
    assert.equal(served.length, 1);
  });
});

/** A targeted run as the admission of a configured planner writes it, through the real adapter. */
const targetedRun = (
  change: Partial<PlannerSettings>,
  usage: (call: number) => Json,
  options: Options = {},
) => {
  const planner = offlinePlanner({ ...settings, ...change }, replay),
    live = plannerModel(planner, () => key, loopback()),
    config = targetedConfiguration(targetOf(reel), planner.limits);
  let calls = 0;
  return shortForm(
    { config, target: targetOf(reel) },
    {
      plannerProfile: planner.profileSha256,
      ...options,
      provider: {
        capabilities: planner.capabilities,
        structured: (r, scripted, s) => {
          respond = json(reply(scripted, usage(calls++)));
          return live.structured(r, s);
        },
      },
    },
    persisted(),
  );
};

test("a targeted run of the planner completes within the default limits, at the real price", async () => {
  served = [];
  const w = targetedRun({}, () => ({ input_tokens: 2000, output_tokens: 300 }));
  await w.start();
  assert.deepEqual(w.outcome(), { state: "Completed", planningStop: null });
  assert.equal(served.length, w.saved.calls.length);
  assert.ok(served.length >= 2);
  let cost = 0;
  for (const call of w.saved.calls) {
    const { capabilities } = offlinePlanner(settings, replay);
    cost += usagePrice(capabilities, call.receipt!.usage)!;
    assert.ok(call.reservation.costMicros > 7000);
  }
  // 2000 x 2 + 300 x 10 micro-dollars for a call.
  assert.equal(cost, 7000 * served.length);
  const reserved = w.saved.calls.reduce((sum, call) => sum + call.reservation.costMicros, 0);
  assert.ok(reserved < settings.maxCostMicrosPerRun, `${reserved}`);
});

test("the limits of the operator stop a run, at the real price", async () => {
  // Nothing is sent when the first call could cost more than the run may.
  served = [];
  const poor = targetedRun({ maxCostMicrosPerRun: 1000 }, () => ({}));
  await poor.start();
  assert.deepEqual(poor.outcome(), { state: "Failed", planningStop: "COST_BUDGET" });
  assert.equal(served.length, 0);
  const small = targetedRun({ maxTokensPerRun: 1024 }, () => ({}));
  await small.start();
  assert.deepEqual(small.outcome(), { state: "Failed", planningStop: "TOKEN_BUDGET" });
  assert.equal(served.length, 0);
  // A reply that says it cost more than its reservation is the last one. Its tokens are within the
  // reservation, which counts each byte of the request: only the price of the output is above.
  const costly = targetedRun({}, () => ({ input_tokens: 1, output_tokens: 20_000 }));
  await costly.start();
  assert.deepEqual(costly.outcome(), { state: "Failed", planningStop: "COST_BUDGET" });
  assert.equal(served.length, 1);
});

test("a run is driven only by the profile that its permit names", async () => {
  served = [];
  const other = targetedRun({}, () => ({}), { plannerProfile: "f".repeat(64) });
  await assert.rejects(other.start(), { code: "forbidden" });
  // The permit of a replay takes no planner that could reach the provider.
  const live = configuredPlanner(settings),
    unpermitted = shortForm(
      {},
      { provider: { capabilities: live.capabilities, structured: async () => assert.fail() } },
    );
  await assert.rejects(unpermitted.start(), { code: "forbidden" });
  // Nor does the permit of a planner take a recorded reply.
  const replayed = world({ plannerProfile: live.profileSha256 }, persisted());
  await assert.rejects(replayed.start(), { code: "forbidden" });
  assert.equal(served.length, 0);
});

test("both kinds of run say that a configured planner has them, with its limits", () => {
  const { limits } = configuredPlanner(settings);
  for (const c of [
    targetedConfiguration({ platform: "tiktok", durationUs: "45000000" }, limits),
    revisionConfiguration({ request: "Louder music", creativity: "balanced" }, limits),
  ]) {
    assert.equal(c.planner, "configured");
    assert.deepEqual(
      [c.limits.reservedTokens, c.limits.reservedCostMicros],
      [settings.maxTokensPerRun, settings.maxCostMicrosPerRun],
    );
    assert.deepEqual(LoopConfigurationSchema.parse(JSON.parse(JSON.stringify(c))), c);
    // The largest request of such a run fits the window of the profile.
    assert.ok(estimateRequest(request()) + c.limits.maxOutputTokens < 262_144);
  }
});

test("a configured planner gets music and B-roll from the fields of the creator, and from nothing else", () => {
  const { limits } = configuredPlanner(settings),
    plain = { platform: "tiktok", durationUs: "45000000" } as const,
    musical = { ...plain, musicMood: "calm" } as const,
    covered = { ...plain, broll: true } as const,
    silent = targetedConfiguration(plain, limits),
    heard = targetedConfiguration(musical, limits),
    shown = targetedConfiguration(covered, limits);
  assert.equal(silent.requiredCapabilities.includes("music"), false);
  assert.equal(silent.requiredCapabilities.includes("broll"), false);
  assert.deepEqual(shown, {
    ...silent,
    requiredCapabilities: [...silent.requiredCapabilities, "broll"],
    shortForm: { audience: "", target: covered },
  });
  assert.deepEqual(heard, {
    ...silent,
    requiredCapabilities: [...silent.requiredCapabilities, "music"],
    shortForm: { audience: "", target: musical },
  });
  // The worker binds a stored session to the target of its run again, and refuses one that differs.
  for (const [config, target] of [
    [silent, plain],
    [heard, musical],
    [shown, covered],
  ] as const)
    assert.deepEqual(withRunTarget(config, target), config);
});

/** https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules */
test("every output schema is in the subset that structured outputs accept", () => {
  const schemas: Record<string, Readonly<Record<string, unknown>>> = {
    editPlanJsonSchema,
    editPlanV1_2JsonSchema,
    highlightPlanJsonSchema,
    highlightScoresJsonSchema,
    revisionReadingJsonSchema,
    shortFormReadingJsonSchema: shortFormReadingJsonSchema(targetOf(reel)),
  };
  const accepted = [
    "$defs",
    "$ref",
    "additionalProperties",
    "anyOf",
    "const",
    "description",
    "enum",
    "items",
    "properties",
    "required",
    "type",
  ];
  for (const [name, schema] of Object.entries(schemas)) {
    let optional = 0,
      unions = 0;
    const visit = (node: Json, where: string) => {
      for (const field of Object.keys(node))
        assert.ok(accepted.includes(field), `${where} has ${field}`);
      if (Array.isArray(node.type) || node.anyOf) unions++;
      if (node.type === "object") {
        assert.equal(node.additionalProperties, false, where);
        const names = Object.keys(node.properties as Json);
        optional += names.filter(
          (n) => !(node.required as string[] | undefined)?.includes(n),
        ).length;
      }
      for (const group of [node.properties, node.$defs])
        for (const [key, child] of Object.entries((group ?? {}) as Json))
          visit(child as Json, `${where}.${key}`);
      if (node.items) visit(node.items as Json, `${where}[]`);
      for (const branch of (node.anyOf ?? []) as Json[]) visit(branch, `${where}|`);
    };
    visit(claudeOutputSchema(schema), name);
    assert.ok(optional <= 24, `${name}: ${optional} optional fields`);
    assert.ok(unions <= 16, `${name}: ${unions} unions`);
  }
});
