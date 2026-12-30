/** QA-PRELLM-R2-1: a reply that reports more usage than its call reserved stops the run, also when the
 * worker is lost right after the reply is stored. The usage and the prices are synthetic. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelAuditV1 } from "@editagent/schemas";
import {
  configuration,
  owner,
  persisted,
  project,
  world,
  type Options,
  type Saved,
  type World,
} from "./fixtures/loop-world.test.js";
import { reel, shortForm, shortFormConfiguration } from "./fixtures/short-form-world.test.js";
import { StyleMemory } from "./fixtures/style-memory.test.js";
import { budgetStopOf } from "./model-calls.js";
import type { ProviderCapabilities } from "./provider.js";
import { revisionConfiguration } from "./revision.js";

const untouched = { stepIntents: 0, commits: 0, renders: 0 };
const failed = (planningStop: string) => ({ state: "Failed", planningStop });
const limits = { maxIterations: 3, reservedCostMicros: 1_000_000 };
/** One micro for each output token. A call reserves the price of 3 x 1024 of them. */
const prices = { input: 0, output: 1_000_000 },
  reservedCost = 3 * 1024;
const remembered = async () => {
  const memory = new StyleMemory();
  await memory.settings(project, owner, { aspectRatio: "16:9" });
  return memory;
};
/** A short-form run whose calls are a reading, the warning and a score. */
type Bad = { readonly at: number; readonly malformed: boolean };
const reelRun = (
  { at, malformed }: Bad,
  options: Options,
  saved: Saved,
  asked = saved.calls.length,
) =>
  shortForm(
    {
      config: {
        limits: { ...shortFormConfiguration.limits, ...limits },
        requiredCapabilities: [...shortFormConfiguration.requiredCapabilities, "creative_memory"],
      },
      reading: (n) => (malformed && n + asked === at ? "A Reel, sure!" : reel),
    },
    {
      prices,
      ...(malformed && at === 2 ? { scores: () => "All of them." } : {}),
      ...options,
    },
    saved,
  );
const ledger = (calls: readonly ModelAuditV1[]) =>
  calls.map(({ callId: _callId, receipt, ...audit }) => ({
    ...audit,
    receipt: receipt && { ...receipt, durationMs: 0 },
  }));
const left = (w: World) => ({
  outcome: w.outcome(),
  calls: ledger(w.saved.calls),
  results: [...w.saved.results.keys()],
  feedback: w.saved.feedbackEvents,
  effects: w.effects,
});
/** As a build from before the stop was stored: a valid reply above its reservation was kept. */
const legacy = (saved: Saved, reply: unknown): Saved => {
  const calls = saved.calls.map(({ budgetStop: _stop, ...call }) => call),
    last = calls.at(-1)!;
  return {
    ...saved,
    calls,
    results:
      last.outcome === "succeeded"
        ? new Map([...saved.results, [last.requestSha256, reply]])
        : saved.results,
  };
};
const copy = (saved: Saved): Saved => ({
  ...saved,
  calls: [...saved.calls],
  results: new Map(saved.results),
});

test("QA-PRELLM-R2-1: a reply above its reservation stops a run, live and after two restarts", async (t) => {
  for (const [name, output, stop] of [
    ["tokens and cost", 1_000_000, "TOKEN_BUDGET"],
    ["cost alone", reservedCost + 1, "COST_BUDGET"],
    ["tokens alone", 1_000_000, "TOKEN_BUDGET"],
  ] as const)
    // Without a price only the rule for tokens can stop a run. One place shows that.
    for (const at of name === "tokens alone" ? [1] : [0, 1, 2])
      for (const malformed of [false, true])
        await t.test(`${name}, call ${at}, ${malformed ? "malformed" : "valid"}`, async () => {
          const bad = { at, malformed },
            price = name === "tokens alone" ? { input: 0, output: 0 } : prices,
            usage = (asked: number) => (n: number) => ({
              inputTokens: 1,
              outputTokens: n + asked === at ? output : 1,
            }),
            memory = await remembered(),
            control = reelRun(bad, { prices: price, memory, usage: usage(0) }, persisted());
          await control.start();
          assert.deepEqual(control.outcome(), failed(stop));
          assert.deepEqual(control.effects, untouched);
          assert.equal(control.requests.length, at + 1);
          assert.equal(memory.rows.length, 1);
          const last = control.saved.calls.at(-1)!;
          // The call is charged once, keeps its receipt and says what the reply was.
          assert.equal(last.budgetStop, stop);
          assert.equal(last.outcome, malformed ? "failed" : "succeeded");
          assert.equal(last.failure, malformed ? "invalid_response" : null);
          assert.equal(last.receipt!.usage.outputTokens, output);
          assert.ok(!control.saved.results.has(last.requestSha256));
          assert.ok(control.saved.calls.slice(0, -1).every((c) => !("budgetStop" in c)));
          assert.equal(control.saved.feedbackEvents, 0);

          const saved = { ...persisted(), deadline: control.saved.deadline },
            first = reelRun(
              bad,
              { prices: price, memory, usage: usage(0), diesAfterCalls: at + 1 },
              saved,
              0,
            );
          await assert.rejects(first.start(), { code: "fenced" });
          assert.deepEqual(ledger(saved.calls), ledger(control.saved.calls));
          const older = legacy(copy(saved), at === 2 ? { scores: [] } : reel);
          for (const [store, build] of [
            [saved, "this build"],
            [older, "an older build"],
          ] as const) {
            const stored = ledger(store.calls);
            for (const death of [{ diesBeforeStop: true }, {}]) {
              const w = reelRun(bad, { prices: price, memory, ...death }, store);
              if ("diesBeforeStop" in death) await assert.rejects(w.start(), { code: "fenced" });
              else {
                await w.start();
                assert.deepEqual(w.outcome(), failed(stop), build);
              }
              assert.deepEqual([w.requests.length, w.effects], [0, untouched], build);
              // A restart adds nothing, takes nothing back and does not rewrite an older row.
              assert.deepEqual(ledger(w.saved.calls), stored, build);
              assert.equal(memory.rows.length, 1);
              if (build === "this build" && !("diesBeforeStop" in death))
                assert.deepEqual(left(w), left(control));
            }
          }
        });
});

test("QA-PRELLM-R2-1: exactly the reservation is within it", async () => {
  const learn = reelRun({ at: -1, malformed: false }, { memory: await remembered() }, persisted());
  await learn.start();
  assert.deepEqual(learn.outcome(), { state: "Completed", planningStop: null });
  const { tokens, costMicros } = learn.saved.calls[1]!.reservation;
  assert.equal(costMicros, reservedCost);
  for (const [usage, stop] of [
    [{ inputTokens: tokens - reservedCost, outputTokens: reservedCost }, null],
    [{ inputTokens: tokens - reservedCost + 1, outputTokens: reservedCost }, "TOKEN_BUDGET"],
    [{ inputTokens: tokens - reservedCost - 1, outputTokens: reservedCost + 1 }, "COST_BUDGET"],
  ] as const) {
    const saved = { ...persisted(), deadline: learn.saved.deadline },
      options = {
        memory: await remembered(),
        usage: (n: number) => (n === 1 ? usage : { inputTokens: 1, outputTokens: 1 }),
      },
      first = reelRun({ at: -1, malformed: false }, { ...options, diesAfterCalls: 2 }, saved);
    await assert.rejects(first.start(), { code: "fenced" });
    const w = reelRun({ at: -1, malformed: false }, { memory: options.memory }, saved);
    await w.start();
    assert.deepEqual(w.outcome(), stop ? failed(stop) : { state: "Completed", planningStop: null });
    assert.equal(w.requests.length, stop ? 0 : 1);
  }
});

test("QA-PRELLM-R2-1: general and revision runs find no rejected reply either", async (t) => {
  const kinds: Record<string, (options: Options, saved: Saved) => World> = {
    highlights: (options, saved) =>
      world({ ...options, config: { limits: { ...configuration.limits } } }, saved),
    revision: (options, saved) =>
      world(
        {
          ...options,
          revision: {
            config: revisionConfiguration({
              request: "Remove the coffee machine part",
              creativity: "balanced",
            }),
            reading: () => ({
              intent: "remove",
              reference: { kind: "topic", phrase: "coffee machine", which: "only" },
            }),
          },
        },
        saved,
      ),
  };
  for (const [kind, start] of Object.entries(kinds))
    await t.test(kind, async () => {
      const usage = () => ({ inputTokens: 1, outputTokens: 1_000_000 }),
        control = start({ usage }, persisted());
      await control.start();
      assert.deepEqual(control.outcome(), failed("TOKEN_BUDGET"));
      assert.equal(control.saved.calls[0]!.outcome, "succeeded");
      const saved = { ...persisted(), deadline: control.saved.deadline },
        first = start({ usage, diesAfterCalls: 1 }, saved);
      await assert.rejects(first.start(), { code: "fenced" });
      assert.equal(saved.results.size, 0);
      const w = start({}, saved);
      await w.start();
      assert.deepEqual(left(w), left(control));
      assert.equal(w.requests.length, 0);
    });
});

test("QA-PRELLM-R2-1: a record that cannot be checked is not used, and a stop is never taken back", async (t) => {
  const stopped = async () => {
    const saved = persisted(),
      w = reelRun(
        { at: -1, malformed: false },
        { memory: await remembered(), diesAfterCalls: 1 },
        saved,
      );
    await assert.rejects(w.start(), { code: "fenced" });
    return saved;
  };
  const other = "0".repeat(64);
  for (const [name, stop, edit] of [
    ["a success without a receipt", "PLAN_INVALID", (c) => ({ ...c, receipt: null })],
    [
      "a stop without a receipt",
      "PLAN_INVALID",
      (c) => ({ ...c, receipt: null, budgetStop: "TOKEN_BUDGET" }),
    ],
    [
      "a receipt for another request",
      "PLAN_INVALID",
      (c) => ({ ...c, receipt: { ...c.receipt!, requestSha256: other } }),
    ],
    [
      "a receipt under other prices",
      "PLAN_INVALID",
      (c) => ({ ...c, receipt: { ...c.receipt!, profileSha256: other } }),
    ],
    [
      "a call under other prices",
      "PLAN_INVALID",
      (c) => ({ ...c, providerProfile: { ...c.providerProfile, profileSha256: other } }),
    ],
    ["a call for another context", "PLAN_INVALID", (c) => ({ ...c, contextSha256: other })],
    ["another place in the ledger", "PLAN_INVALID", (c) => ({ ...c, ordinal: 1 })],
    [
      "a stop that the usage does not show",
      "COST_BUDGET",
      (c) => ({ ...c, budgetStop: "COST_BUDGET" }),
    ],
  ] as [string, string, (call: ModelAuditV1) => ModelAuditV1][])
    await t.test(name, async () => {
      const saved = await stopped(),
        w = reelRun(
          { at: -1, malformed: false },
          { memory: await remembered() },
          { ...saved, calls: saved.calls.map(edit) },
        );
      await w.start();
      assert.deepEqual(w.outcome(), failed(stop));
      assert.deepEqual([w.requests.length, w.effects], [0, untouched]);
    });
  await t.test("a worker with other prices", async () => {
    const w = reelRun(
      { at: -1, malformed: false },
      { memory: await remembered(), prices: { input: 0, output: 1 } },
      await stopped(),
    );
    await w.start();
    assert.deepEqual(w.outcome(), failed("PROVIDER_UNAVAILABLE"));
    assert.equal(w.requests.length, 0);
  });
  await t.test("lost access comes first", async () => {
    const saved = await stopped(),
      w = reelRun(
        { at: -1, malformed: false },
        { memory: await remembered(), accessLost: true },
        {
          ...saved,
          calls: saved.calls.map((c) => ({ ...c, budgetStop: "TOKEN_BUDGET" as const })),
        },
      );
    await w.start();
    assert.equal(w.outcome().state, "Failed");
    assert.notEqual(w.outcome().planningStop, "TOKEN_BUDGET");
    assert.equal(w.requests.length, 0);
  });
});

test("the limit itself: tokens first, no price, no reported usage, and numbers that are too large", () => {
  const capabilities = (pricing: ProviderCapabilities["pricing"]) =>
      ({ pricing }) as ProviderCapabilities,
    priced = capabilities({
      version: "v1",
      provenance: "synthetic_fixture",
      inputMicrosPerMillionTokens: 1_000_000,
      outputMicrosPerMillionTokens: 1_000_000,
    }),
    reserved = { tokens: 100, costMicros: 50 };
  for (const [c, inputTokens, outputTokens, expected] of [
    [priced, 25, 25, null],
    [priced, 25, 26, "COST_BUDGET"],
    [priced, 50, 51, "TOKEN_BUDGET"],
    [capabilities(null), 50, 50, null],
    [capabilities(null), 50, 51, "TOKEN_BUDGET"],
    [priced, null, null, null],
    [priced, null, 51, "COST_BUDGET"],
    [priced, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "TOKEN_BUDGET"],
  ] as const)
    assert.equal(budgetStopOf(c, { inputTokens, outputTokens }, reserved), expected);
  assert.equal(
    budgetStopOf(
      capabilities({ ...priced.pricing!, outputMicrosPerMillionTokens: 1e9 }),
      { inputTokens: 0, outputTokens: Number.MAX_SAFE_INTEGER },
      { tokens: Number.MAX_SAFE_INTEGER, costMicros: 1 },
    ),
    "COST_BUDGET",
  );
});
