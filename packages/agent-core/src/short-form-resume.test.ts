/** QA-PRELLM-1 and QA-PRELLM-3: a short-form run that was warned about the remembered style, stopped
 * at any point and resumed, does exactly what a run that never stopped does. The replies are
 * synthetic, on the harness of `fixtures/loop-world.test.ts`. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CreativeMemoryChange } from "@editagent/domain";
import type { EditPlanV1_3, ModelAuditV1, ShortFormReading } from "@editagent/schemas";
import { contentHash } from "@editagent/tool-sdk";
import {
  owner,
  persisted,
  project,
  type Options,
  type Saved,
  type World,
} from "./fixtures/loop-world.test.js";
import {
  reel,
  shortForm,
  shortFormConfiguration,
  type Change,
} from "./fixtures/short-form-world.test.js";
import { StyleMemory } from "./fixtures/style-memory.test.js";
import { ProviderError } from "./provider.js";

const completed = { state: "Completed", planningStop: null };
const failed = (planningStop: string) => ({ state: "Failed", planningStop });
const untouched = { stepIntents: 0, commits: 0, renders: 0 };
/** The smallest budget of a short-form run: one reading, one repair or warning, and one score. */
const smallest = { limits: { ...shortFormConfiguration.limits, maxIterations: 3 } };
const recording = [
  ...shortFormConfiguration.requiredCapabilities,
  "creative_memory",
] as (typeof shortFormConfiguration)["requiredCapabilities"];
const remembers = async (change: CreativeMemoryChange) => {
  const memory = new StyleMemory();
  await memory.settings(project, owner, change);
  return memory;
};
const wide = () => remembers({ aspectRatio: "16:9" });
const plan = (w: World) => w.saved.plan as EditPlanV1_3;
/** The stored rows without what differs in every run: the new ID and the measured time. */
const ledger = (calls: readonly ModelAuditV1[]) =>
  calls.map(({ callId: _callId, receipt, ...audit }) => ({
    ...audit,
    receipt: receipt && { ...receipt, durationMs: 0 },
  }));
const purposes = (w: World) => w.saved.calls.map((c) => [c.purpose ?? "score", c.outcome]);
const messages = (w: World) =>
  w.requests.map(
    (r) =>
      JSON.parse(r.messages.at(-1)!.content) as {
        task: string;
        feedback?: string[];
        warnings?: unknown[];
      },
  );
const readings = (w: World) => messages(w).filter((m) => m.task === "read_short_form_request");
/** What a run leaves behind, so that two of them can be compared. */
const result = (w: World) => ({
  outcome: w.outcome(),
  plan: w.saved.plan && contentHash(w.saved.plan),
  context: w.saved.context!.sha256,
  calls: ledger(w.saved.calls),
  feedbackEvents: w.saved.feedbackEvents,
  timeline: w.receipts.map((r) => [r.tool, r.input]),
  skipped: w.saved.skipped,
});
const unasked = () => assert.fail("a stored reading was asked for again");
/** Runs until the worker dies, then resumes from what the ledger holds. */
async function interrupted(
  change: Change,
  options: Options,
  deadline: number,
  deaths: readonly Pick<Options, "diesAfterCalls" | "diesBeforePlan">[],
  resumed: Change = change,
): Promise<{ last: World; dead: World[]; saved: Saved }> {
  const saved = { ...persisted(), deadline },
    dead: World[] = [];
  for (const death of deaths) {
    const w = shortForm(dead.length ? resumed : change, { ...options, ...death }, saved);
    await assert.rejects(w.start(), { code: "fenced" });
    assert.equal(saved.state, "Planning");
    assert.deepEqual(w.effects, untouched);
    dead.push(w);
  }
  const last = shortForm(resumed, options, saved);
  await last.start();
  return { last, dead, saved };
}

test("QA-PRELLM-1: a restart around the warning changes neither the requests nor the charges", async (t) => {
  const square: ShortFormReading = { ...reel, platform: "square" };
  for (const [name, second, warning, aspect] of [
    [
      "a malformed reply",
      "It is a Reel.",
      { call: 1, selectedCall: 0, rejected: "reply_invalid" },
      "9:16",
    ],
    ["a changed reading", square, { call: 1, selectedCall: 1, rejected: null }, "1:1"],
    ["the same reading", reel, { call: 1, selectedCall: 1, rejected: null }, "9:16"],
    [
      "a reading without a platform",
      { ...reel, platform: null },
      { call: 1, selectedCall: 0, rejected: "platform_unsupported" },
      "9:16",
    ],
  ] as const)
    await t.test(name, async () => {
      const change: Change = { config: smallest, reading: (n) => (n ? second : reel) },
        control = shortForm(change, { memory: await wide() });
      await control.start();
      assert.deepEqual(control.outcome(), completed);
      assert.deepEqual(plan(control).warning, warning);
      assert.equal(plan(control).output.aspect, aspect);
      assert.deepEqual(purposes(control), [
        ["reading", "succeeded"],
        ["warning", typeof second === "string" ? "failed" : "succeeded"],
        ["score", "succeeded"],
      ]);
      const { deadline } = control.saved,
        options = { memory: await wide() };
      // The worker dies after the first reading. Only the warning is left to ask.
      const early = await interrupted(change, options, deadline, [{ diesAfterCalls: 1 }], {
        ...change,
        reading: () => second,
      });
      assert.equal(readings(early.last).length, 1);
      assert.equal(readings(early.last)[0]!.warnings?.length, 1);
      assert.deepEqual(result(early.last), result(control));
      // It dies after the warning, and again before the plan is stored. Nothing is asked again.
      for (const deaths of [
        [{ diesAfterCalls: 2 }],
        [{ diesBeforePlan: true }],
        [{ diesAfterCalls: 2 }, { diesBeforePlan: true }],
      ]) {
        const { last, dead } = await interrupted(change, options, deadline, deaths, {
          ...change,
          reading: unasked,
        });
        assert.deepEqual(
          [...dead.slice(1), last].flatMap((w) => readings(w)),
          [],
        );
        assert.equal(last.requests.length, 1);
        assert.deepEqual(result(last), result(control));
        assert.ok(readings(dead[0]!).every((m) => m.feedback!.length === 0));
        // The same bytes went to the model, in the same order.
        assert.deepEqual(
          [...dead, last].flatMap((w) => w.requests),
          control.requests,
        );
      }
    });
});

test("QA-PRELLM-1: a repaired first reading comes back with its feedback and gets no warning", async () => {
  const change: Change = { config: smallest, reading: (n) => (n ? reel : "A Reel, sure!") },
    control = shortForm(change, { memory: await wide() });
  await control.start();
  assert.deepEqual(control.outcome(), completed);
  assert.equal(control.saved.feedbackEvents, 1);
  assert.ok(!("warning" in plan(control)));
  for (const [deaths, reading] of [
    [[{ diesAfterCalls: 1 }], () => reel],
    [[{ diesAfterCalls: 2 }], unasked],
    [[{ diesBeforePlan: true }, { diesBeforePlan: true }], unasked],
  ] as const) {
    const { last, dead } = await interrupted(
      change,
      { memory: await wide() },
      control.saved.deadline,
      deaths,
      { ...change, reading },
    );
    const sent = [...dead, last].flatMap((w) => w.requests);
    assert.deepEqual(sent, control.requests);
    assert.deepEqual(
      [...dead, last].flatMap((w) => readings(w)).map((m) => [m.feedback, "warnings" in m]),
      [
        [[], false],
        [["reading_validation_failed"], false],
      ],
    );
    // The event that follows a failed reply can be lost with the worker. The charge cannot.
    const { feedbackEvents: _events, ...rest } = result(last),
      { feedbackEvents: _expected, ...expected } = result(control);
    assert.deepEqual(rest, expected);
  }
});

test("QA-PRELLM-1: a failed score is no reading feedback, and a spent budget stays spent", async (t) => {
  const limits = (maxIterations: number) => ({
    // One reply can score the whole source.
    limits: { ...shortFormConfiguration.limits, maxIterations, maxOutputTokens: 4096 },
  });
  /** The first `bad` replies to a scoring request are unusable. */
  const scores = (bad: number): NonNullable<Options["scores"]> => {
    let seen = 0;
    return (honest) => (seen++ < bad ? "All of them are great." : { scores: honest });
  };
  await t.test("a later score is repaired and no reading is asked again", async () => {
    const change: Change = { config: limits(4) },
      control = shortForm(change, { memory: await wide(), scores: scores(1) });
    await control.start();
    assert.deepEqual(control.outcome(), completed);
    const saved = { ...persisted(), deadline: control.saved.deadline },
      first = shortForm(
        change,
        { memory: await wide(), scores: scores(1), diesAfterCalls: 3 },
        saved,
      );
    await assert.rejects(first.start(), { code: "fenced" });
    const last = shortForm({ ...change, reading: unasked }, { memory: await wide() }, saved);
    await last.start();
    assert.deepEqual(last.outcome(), completed);
    assert.deepEqual(readings(last), []);
    assert.deepEqual(ledger(saved.calls), ledger(control.saved.calls));
    assert.deepEqual(purposes(last), [
      ["reading", "succeeded"],
      ["warning", "succeeded"],
      ["score", "failed"],
      ["score", "succeeded"],
    ]);
    // The same ledger without its plan: the failed score still says nothing about the reading.
    const again = shortForm(
      { ...change, reading: unasked },
      { memory: await wide() },
      { ...saved, state: "Planning", plan: null, calls: saved.calls.slice(0, 3) },
    );
    await again.start();
    assert.deepEqual(again.outcome(), completed);
    assert.deepEqual(readings(again), []);
  });
  await t.test("the smallest budget has no call left for a second score", async () => {
    const change: Change = { config: limits(3) },
      control = shortForm(change, { memory: await wide(), scores: scores(9) });
    await control.start();
    assert.deepEqual(control.outcome(), failed("ITERATION_BUDGET"));
    assert.deepEqual(control.effects, untouched);
    const saved = { ...persisted(), deadline: control.saved.deadline },
      first = shortForm(change, { memory: await wide(), diesBeforePlan: true }, saved);
    await assert.rejects(first.start(), { code: "fenced" });
    const last = shortForm(
      { ...change, reading: unasked },
      { memory: await wide(), scores: scores(9) },
      saved,
    );
    await last.start();
    assert.deepEqual(result(last), result(control));
    assert.equal(saved.calls.length, 3);
  });
});

test("QA-PRELLM-1: a resumed run edits and remembers once", async () => {
  const change: Change = {
      config: { ...smallest, requiredCapabilities: recording },
      reading: (n) => (n ? "It is a Reel." : reel),
    },
    controlMemory = await wide(),
    control = shortForm(change, { memory: controlMemory });
  await control.start();
  const memory = await wide(),
    { last } = await interrupted(
      change,
      { memory },
      control.saved.deadline,
      [{ diesAfterCalls: 2 }, { diesBeforePlan: true }],
      { ...change, reading: unasked },
    );
  assert.deepEqual(last.outcome(), completed);
  assert.deepEqual(last.effects, control.effects);
  assert.deepEqual(result(last), result(control));
  const rows = (m: StyleMemory) => m.rows.map((r) => [r.revision, r.origin, r.change]);
  assert.deepEqual(rows(memory), rows(controlMemory));
  assert.equal(memory.rows.length, 2);
});

test("QA-PRELLM-1: a ledger that this path did not write is refused without a model call", async (t) => {
  const change: Change = { reading: (n) => (n ? "It is a Reel." : reel) },
    stopped = async () => {
      const saved = persisted(),
        w = shortForm(change, { memory: await wide(), diesBeforePlan: true }, saved);
      await assert.rejects(w.start(), { code: "fenced" });
      return saved;
    };
  const withCalls = (saved: Saved, edit: (call: ModelAuditV1, n: number) => ModelAuditV1) => ({
    ...saved,
    calls: saved.calls.map(edit),
  });
  const legacy = ({ purpose: _purpose, ...call }: ModelAuditV1): ModelAuditV1 => call;
  for (const [name, edit] of [
    ["no purpose on any call", legacy],
    ["no purpose on the warning", (c, n) => (n === 1 ? legacy(c) : c)],
    ["a warning that is said to be a reading", (c) => ({ ...c, purpose: "reading" })],
    ["a reading that is said to be a warning", (c) => ({ ...c, purpose: "warning" })],
    ["another request", (c, n) => (n === 1 ? { ...c, requestSha256: "0".repeat(64) } : c)],
  ] as [string, (call: ModelAuditV1, n: number) => ModelAuditV1][])
    await t.test(name, async () => {
      const w = shortForm(
        { reading: unasked },
        { memory: await wide() },
        withCalls(await stopped(), edit),
      );
      await w.start();
      assert.deepEqual(w.outcome(), failed("PLAN_INVALID"));
      assert.deepEqual([w.requests.length, w.effects], [0, untouched]);
      assert.equal(w.saved.calls.length, 2);
    });
  await t.test("a reading whose result is missing", async () => {
    const w = shortForm(
      { reading: unasked },
      { memory: await wide() },
      { ...(await stopped()), results: new Map() },
    );
    await w.start();
    assert.deepEqual(w.outcome(), failed("PLAN_INVALID"));
    assert.equal(w.requests.length, 0);
  });
  await t.test("a warning that this path does not give", async () => {
    const saved = await stopped(),
      [first, second] = saved.calls;
    // Without a memory in its context the run has nothing to warn about.
    const plain = shortForm({}, { diesBeforePlan: true }, persisted());
    await assert.rejects(plain.start(), { code: "fenced" });
    const w = shortForm(
      { reading: unasked },
      {},
      {
        ...plain.saved,
        calls: [plain.saved.calls[0]!, { ...second!, ordinal: 1 }],
      },
    );
    assert.equal(first!.purpose, "reading");
    await w.start();
    assert.deepEqual(w.outcome(), failed("PLAN_INVALID"));
    assert.equal(w.requests.length, 0);
  });
});

test("an outage during a call stops the run, live and after a restart", async () => {
  for (const [code, stop] of [
    ["rate_limited", "PROVIDER_UNAVAILABLE"],
    ["refused", "PROVIDER_REFUSED"],
  ] as const)
    for (const at of [0, 1]) {
      const change: Change = {
          reading: (n) => {
            if (n === at) throw new ProviderError(code);
            return reel;
          },
        },
        control = shortForm(change, { memory: await wide() });
      await control.start();
      // An outage is no answer, so neither a repair nor the first plan replaces it.
      assert.deepEqual(control.outcome(), failed(stop));
      const { last } = await interrupted(
        change,
        { memory: await wide() },
        control.saved.deadline,
        [{ diesAfterCalls: at + 1 }],
        { reading: unasked },
      );
      assert.deepEqual(last.outcome(), failed(stop));
      assert.equal(last.requests.length, 0);
      assert.equal(last.saved.calls.length, at + 1);
    }
});

test("QA-PRELLM-3: the first plan stays when the second reading alone cannot be planned", async (t) => {
  for (const [name, first, second, rejected] of [
    ["no platform", {}, { platform: null }, "platform_unsupported"],
    [
      "a duration above the cap",
      {},
      { platform: "tiktok", durationSeconds: 61 },
      "duration_above_cap",
    ],
    // The source has about 60 seconds of speech, and the preset allows 600.
    [
      "more than the source has",
      {},
      { platform: "square", durationSeconds: 500 },
      "duration_unavailable",
    ],
    ["less than a highlight needs", {}, { durationSeconds: 1 }, "duration_unavailable"],
  ] as const)
    await t.test(name, async () => {
      const change: Change = {
          config: smallest,
          reading: (n) => ({ ...reel, ...(n ? second : first) }),
        },
        w = shortForm(change, { memory: await wide() });
      await w.start();
      assert.deepEqual(w.outcome(), completed);
      assert.deepEqual(plan(w).constraints, reel);
      assert.deepEqual(plan(w).warning, { call: 1, selectedCall: 0, rejected });
      // The reply itself was valid, and the ledger says so. The run refused nothing.
      assert.equal(w.saved.calls[1]!.outcome, "succeeded");
      assert.deepEqual([w.saved.refusal, w.shortFormRefusals, w.refusals], [null, [], []]);
      const { last } = await interrupted(
        change,
        { memory: await wide() },
        w.saved.deadline,
        [{ diesBeforePlan: true }],
        { ...change, reading: unasked },
      );
      assert.deepEqual(result(last), result(w));
    });
  await t.test("a stored record of the warning survives a restart after the plan", async () => {
    const change: Change = { reading: (n) => (n ? { ...reel, platform: null } : reel) },
      saved = persisted(),
      first = shortForm(change, { memory: await wide(), diesAfterCalls: 3 }, saved);
    await assert.rejects(first.start(), { code: "fenced" });
    const last = shortForm({ reading: unasked }, { memory: await wide() }, saved);
    await last.start();
    assert.deepEqual(last.outcome(), completed);
    assert.equal(plan(last).warning!.rejected, "platform_unsupported");
  });
});

test("QA-PRELLM-3: every other failure still ends the run", async (t) => {
  await t.test("the first reading is refused", async () => {
    for (const [reading, code] of [
      [{ ...reel, platform: null }, "platform_unsupported"],
      [{ ...reel, platform: "tiktok", durationSeconds: 61 }, "duration_above_cap"],
    ] as const) {
      const w = shortForm({ reading: () => reading }, { memory: await wide() });
      await w.start();
      assert.deepEqual(w.outcome(), failed("CAPABILITY_UNAVAILABLE"));
      assert.equal(w.saved.refusal!.code, code);
      assert.equal(w.requests.length, 1);
    }
  });
  await t.test("neither duration fits the source", async () => {
    const w = shortForm(
      {
        reading: (n) => ({ ...reel, platform: n ? "square" : "reels", durationSeconds: 90 + n }),
      },
      { memory: await wide() },
    );
    await w.start();
    assert.deepEqual(w.outcome(), failed("CAPABILITY_UNAVAILABLE"));
    assert.equal(w.refusals[0]!.requestedDurationUs, "91000000");
  });
  for (const [name, stop, fail] of [
    [
      "a tool that is no longer the authorized one",
      "CAPABILITY_UNAVAILABLE",
      (tool: object) => ({ ...tool, fingerprint: "0".repeat(64) }),
    ],
    [
      "an unexpected exception",
      null,
      () => {
        throw new TypeError("registry lost");
      },
    ],
  ] as [string, string | null, (tool: object) => unknown][])
    await t.test(name, async () => {
      let w: World | null = null;
      const reading = (n: number) => {
        if (n) {
          const { registry } = w!,
            lookup = registry.lookup.bind(registry);
          Object.defineProperty(registry, "lookup", {
            value: (tool: string, version: string) => fail(lookup(tool, version)),
          });
        }
        return n ? { ...reel, platform: "square" } : reel;
      };
      w = shortForm({ reading }, { memory: await wide() });
      await w.start();
      assert.deepEqual(w.outcome(), { state: "Failed", planningStop: stop });
      assert.equal(w.requests.length, 2);
      assert.equal(w.saved.plan, null);
      assert.deepEqual(w.effects, untouched);
    });
});
