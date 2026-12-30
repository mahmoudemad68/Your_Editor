/** QA-PRELLM-1, 3, R2-2, R2-3, R3-2 and R3-3: a short-form run that was warned about the remembered
 * style, stopped at any point and resumed, does exactly what a run that never stopped does. The replies are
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
      const change: Change = {
          config: smallest,
          reading: (n) => (n ? second : reel),
          // Only an open request leaves the platform to the second reading.
          ...(second === square ? { request: "Make a 45-second video about pricing" } : {}),
        },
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
    // QA-PRELLM-R2-3: the event is stored together with the failed reply, so it is there once.
    assert.deepEqual(result(last), result(control));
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
      "source_too_short",
    ],
    ["less than a highlight needs", {}, { durationSeconds: 1 }, "invalid_target"],
    ["more units than can be scored", {}, { durationSeconds: 5 }, "source_too_long"],
    ["another platform than the request", {}, { platform: "square" }, "request_conflict"],
    ["another length than the request", {}, { durationSeconds: 30 }, "request_conflict"],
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

const spoken = {
  tiktok: "Make a 61-second TikTok.",
  arabic: "اصنع تيك توك مدته ٦١ ثانية",
  words: "اصنع تيك توك مدته دقيقة وثانية",
};
const tiktok = (durationSeconds: number | null): ShortFormReading => ({
  ...reel,
  platform: "tiktok",
  durationSeconds,
});
const cap = (seconds: number) => ({
  code: "duration_above_cap",
  platform: "tiktok",
  requestedDurationUs: `${seconds}000000`,
  maximumDurationUs: "60000000",
});
/** The run asks for the two fields, and says what the text does state. */
const unsettled = (seconds: number | null, platform: string | null = "tiktok") => ({
  code: "target_required",
  platform,
  requestedDurationUs: seconds === null ? null : `${seconds}000000`,
  maximumDurationUs: null,
});
/** The run and one that is lost after each number of calls, or before its plan. All end alike. The
 * words of a request do not change how a run restarts, so other wordings of a case are only `live`. */
async function everywhere(change: Change, check: (w: World) => void, live = false): Promise<World> {
  const full: Change = {
      ...change,
      config: { ...change.config, ...smallest, requiredCapabilities: recording },
    },
    memory = await wide(),
    control = shortForm(full, { memory });
  await control.start();
  check(control);
  const refused = control.saved.plan === null,
    before = control.saved.calls.filter((c) => c.purpose).length;
  if (refused) {
    assert.deepEqual(control.effects, untouched);
    assert.equal(memory.rows.length, 1);
  }
  if (live) return control;
  for (const death of [
    ...Array.from({ length: before }, (_, n) => ({ diesAfterCalls: n + 1 })),
    ...(refused ? [{ diesBeforeStop: true }] : [{ diesBeforePlan: true }]),
  ]) {
    const saved = { ...persisted(), deadline: control.saved.deadline },
      again = await wide(),
      first = shortForm(full, { memory: again, ...death }, saved);
    await assert.rejects(first.start(), { code: "fenced" });
    const asked = saved.calls.length,
      reading = full.reading as (n: number) => unknown,
      last = shortForm({ ...full, reading: (n) => reading(n + asked) }, { memory: again }, saved);
    await last.start();
    check(last);
    assert.deepEqual(result(last), result(control));
    assert.deepEqual(last.saved.refusal, control.saved.refusal);
    assert.deepEqual([...first.requests, ...last.requests], control.requests);
    assert.equal(again.rows.length, memory.rows.length);
    if (refused) assert.deepEqual(last.effects, untouched);
  }
  return control;
}

test("QA-PRELLM-R2-2: a stated length above the cap is refused, whatever the readings say", async (t) => {
  for (const [language, request] of Object.entries(spoken))
    for (const [name, first, second] of [
      ["the second reading is right", tiktok(45), tiktok(61)],
      ["the first reading is right", tiktok(61), tiktok(45)],
      ["both are wrong", tiktok(45), tiktok(30)],
      ["the second is no reply", tiktok(45), "A TikTok, sure!"],
      ["another platform allows it", { ...reel, durationSeconds: 61 }, tiktok(45)],
    ] as const)
      await t.test(`${language}: ${name}`, async () => {
        const w = await everywhere(
          { request, reading: (n) => (n ? second : first) },
          (run) => {
            assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
            assert.deepEqual(run.saved.refusal, cap(61));
            assert.equal(run.shortFormRefusals.length, 1);
            assert.equal(run.shortFormRefusals[0]!.code, "duration_above_cap");
          },
          language !== "tiktok",
        );
        // No reading can help, so none is paid for after the first.
        assert.equal(w.requests.length, 1);
      });
  await t.test("without a warning", async () => {
    for (const memory of [undefined, await remembers({ aspectRatio: "9:16" })]) {
      const w = shortForm(
        { request: spoken.tiktok, reading: () => tiktok(45) },
        memory ? { memory } : {},
      );
      await w.start();
      assert.deepEqual(w.outcome(), failed("CAPABILITY_UNAVAILABLE"));
      assert.deepEqual(w.saved.refusal, cap(61));
      assert.deepEqual([w.requests.length, w.effects, w.saved.plan], [1, untouched, null]);
    }
  });
  await t.test("the platform is only in the reading", async () => {
    await everywhere(
      { request: "Make a 61-second vertical video", reading: () => tiktok(45) },
      (run) => {
        assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
        assert.deepEqual(run.saved.refusal, cap(61));
      },
    );
  });
  await t.test("a plan that an older build has stored", async () => {
    const saved = persisted(),
      change: Change = { request: "Make a TikTok", reading: () => tiktok(45) },
      first = shortForm(change, { diesAfterCalls: 2 }, saved);
    await assert.rejects(first.start(), { code: "fenced" });
    assert.ok(saved.plan);
    const last = shortForm({ ...change, request: spoken.tiktok, reading: unasked }, {}, saved);
    await last.start();
    assert.deepEqual(last.outcome(), failed("CAPABILITY_UNAVAILABLE"));
    assert.deepEqual(last.saved.refusal, cap(61));
    assert.deepEqual([last.requests.length, last.effects], [0, untouched]);
  });
});

test("QA-PRELLM-R2-2: the first plan stays only when the request shows that the second reading is wrong", async (t) => {
  const readings = (first: unknown, second: unknown) => (n: number) => (n ? second : first),
    seen = new Set<string>(),
    /** Whether an earlier case has replayed this result already. */
    again = (result: string) => seen.has(result) || !seen.add(result);
  for (const [request, first, second, rejected] of [
    ["Make a 45-second TikTok.", tiktok(45), tiktok(61), "duration_above_cap"],
    ["اصنع تيك توك مدته ٤٥ ثانية", tiktok(45), tiktok(61), "duration_above_cap"],
    ["اصنع تيك توك مدته خمس وأربعين ثانية", tiktok(45), tiktok(61), "duration_above_cap"],
    ["Make a TikTok about pricing.", tiktok(null), tiktok(61), "duration_above_cap"],
    [
      "Make a 45-second TikTok.",
      tiktok(45),
      { ...tiktok(45), platform: null },
      "platform_unsupported",
    ],
    ["Make a 45-second TikTok.", tiktok(45), tiktok(1), "invalid_target"],
    ["Make a 45-second TikTok.", tiktok(45), tiktok(10), "source_too_long"],
    [
      "Make a 45-second TikTok.",
      tiktok(45),
      { ...reel, platform: "square", durationSeconds: 500 },
      "source_too_short",
    ],
    [
      "Make a TikTok about pricing.",
      tiktok(45),
      { ...reel, platform: "tiktok", durationSeconds: 1 },
      "invalid_target",
    ],
    ["Make a 45-second TikTok.", tiktok(45), tiktok(30), "request_conflict"],
    ["Make a 45-second TikTok.", tiktok(45), "A TikTok, sure!", "reply_invalid"],
    ["Make a short TikTok.", tiktok(45), "A TikTok, sure!", "reply_invalid"],
  ] as const)
    await t.test(`kept, ${rejected}: ${request}`, async () => {
      await everywhere(
        { request, reading: readings(first, second) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, first);
          assert.deepEqual(plan(run).warning, { call: 1, selectedCall: 0, rejected });
          // The reply is what it was: a valid reading does not become a failed call.
          assert.equal(
            run.saved.calls[1]!.outcome,
            rejected === "reply_invalid" ? "failed" : "succeeded",
          );
          assert.deepEqual(
            [run.saved.refusal, run.shortFormRefusals, run.refusals],
            [null, [], []],
          );
        },
        again(`kept ${rejected}`),
      );
    });
  const nowhere = {
    code: "platform_unsupported",
    platform: null,
    requestedDurationUs: "45000000",
    maximumDurationUs: null,
  };
  for (const [request, first, second, refusal] of [
    ["Make a short TikTok.", tiktok(45), tiktok(61), cap(61)],
    ["اصنع تيك توك قصير", tiktok(45), tiktok(61), cap(61)],
    // The first reading is wrong too, so there is nothing to keep.
    ["Make a 45-second TikTok.", tiktok(30), tiktok(61), cap(61)],
    ["Make a 45-second Snapchat video.", tiktok(45), { ...tiktok(45), platform: null }, nowhere],
    ["Make a 45-second video.", tiktok(45), { ...tiktok(45), platform: null }, nowhere],
  ] as const)
    await t.test(`refused, ${refusal.code}: ${request}`, async () => {
      await everywhere(
        { request, reading: readings(first, second) },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, refusal);
          assert.equal(run.shortFormRefusals.at(-1)!.code, refusal.code);
        },
        again(`refused ${refusal.code}`),
      );
    });
  for (const [seconds, code] of [
    [1, "invalid_target"],
    [10, "source_too_long"],
    [500, "source_too_short"],
  ] as const)
    await t.test(`refused, ${code}: an open length`, async () => {
      const second = { ...reel, platform: "square", durationSeconds: seconds };
      await everywhere(
        { request: "Make a short video about pricing", reading: readings(reel, second) },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.equal(run.refusals.at(-1)!.code, code);
          assert.equal(run.refusals.at(-1)!.requestedDurationUs, `${seconds}000000`);
        },
      );
    });
  await t.test("the source allows neither", async () => {
    await everywhere(
      {
        request: "Make a 90-second Reel.",
        reading: readings({ ...reel, durationSeconds: 90 }, { ...reel, durationSeconds: 91 }),
      },
      (run) => {
        assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
        assert.deepEqual(run.saved.refusal, {
          code: "duration_above_cap",
          platform: "reels",
          requestedDurationUs: "91000000",
          maximumDurationUs: "90000000",
        });
      },
    );
  });
  await t.test("a mistaken first reading is corrected", async () => {
    await everywhere(
      { request: "Make a 45-second TikTok.", reading: readings(tiktok(30), tiktok(45)) },
      (run) => {
        assert.deepEqual(run.outcome(), completed);
        assert.deepEqual(plan(run).constraints, tiktok(45));
        assert.deepEqual(plan(run).warning, { call: 1, selectedCall: 1, rejected: null });
      },
    );
  });
  for (const [name, first, second] of [
    ["both contradict the request", tiktok(30), tiktok(20)],
    ["the first does and the second is no reply", tiktok(30), "A TikTok, sure!"],
    ["the platform is another one", reel, { ...reel, durationSeconds: 30 }],
  ] as const)
    await t.test(`stopped: ${name}`, async () => {
      const change = { request: "Make a 45-second TikTok.", reading: readings(first, second) },
        check = (run: World) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, unsettled(45));
        };
      if (name !== "both contradict the request") await everywhere(change, check);
      // The first of its two reasons is that 20 seconds cannot be prepared.
      else
        await everywhere(change, (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.equal(run.refusals.at(-1)!.code, "source_too_long");
        });
    });
  await t.test("stopped: one reading that contradicts the request, without a warning", async () => {
    const w = shortForm({ request: "Make a 45-second TikTok.", reading: () => tiktok(30) });
    await w.start();
    assert.deepEqual(w.outcome(), failed("CAPABILITY_UNAVAILABLE"));
    assert.deepEqual(w.saved.refusal, unsettled(45));
    assert.deepEqual([w.requests.length, w.effects, w.saved.plan], [1, untouched, null]);
    // The reply was a valid one, and the ledger says so.
    assert.equal(w.saved.calls[0]!.outcome, "succeeded");
  });
});

test("QA-PRELLM-R3-2: a length in another sentence holds against two wrong readings", async (t) => {
  const finished = {
    English: (n: number) =>
      `Make a TikTok about pricing. The finished video must be exactly ${n} seconds long.`,
    Arabic: (n: number) =>
      `اصنع تيك توك عن التسعير. يجب أن يكون الفيديو النهائي ${n} ثانية بالضبط.`,
    "Arabic, its length": (n: number) =>
      `اصنع تيك توك عن التسعير. يجب أن تكون مدة الفيديو النهائي ${n.toLocaleString("ar-EG")} ثانية.`,
  };
  for (const [language, request] of Object.entries(finished))
    await t.test(language, async () => {
      // Above the cap: refused with the cap, whatever is read.
      for (const reading of [tiktok(45), tiktok(null), { ...reel, durationSeconds: 61 }])
        await everywhere(
          { request: request(61), reading: () => reading },
          (run) => {
            assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
            assert.deepEqual(run.saved.refusal, cap(61));
            assert.equal(run.shortFormRefusals.length, 1);
          },
          language !== "English" || reading.durationSeconds !== 45,
        );
      // Below it: only a plan with that length is made.
      const kept = shortForm({ request: request(45), reading: () => tiktok(45) });
      await kept.start();
      assert.deepEqual(kept.outcome(), completed);
      assert.equal(plan(kept).targetDurationUs, "45000000");
      for (const options of [{}, { memory: await wide() }]) {
        const wrong = shortForm({ request: request(45), reading: () => tiktok(50) }, options);
        await wrong.start();
        assert.deepEqual(wrong.outcome(), failed("CAPABILITY_UNAVAILABLE"));
        assert.deepEqual(wrong.saved.refusal, unsettled(45));
        assert.deepEqual([wrong.effects, wrong.saved.plan], [untouched, null]);
      }
    });
});

test("QA-PRELLM-R3-2: a length that the text leaves open is asked for before any reading", async (t) => {
  for (const [request, live, platform] of [
    ["Make a TikTok about pricing. The finished video must be 45 to 61 seconds long.", false],
    ["Make a 45-second TikTok. The finished video must be exactly 61 seconds long.", true],
    ["Make a TikTok of about a minute.", true],
    // The grammar does not know this form, so the platform is open too.
    ["Make a 45 to 61-second TikTok.", true, null],
    ["Make a 61 TikTok.", true, null],
    ["Make a TikTok about pricing in 61 seconds.", true],
    ["Make a TikTok. The finished video must be as long as possible.", true],
    ["اصنع تيك توك حوالي دقيقة", true],
    ["اصنع تيك توك. يجب أن يكون الفيديو النهائي بين ٤٥ و٦١ ثانية.", true],
  ] as readonly (readonly [string, boolean, null?])[])
    await t.test(request, async () => {
      const w = await everywhere(
        { request, reading: () => tiktok(45) },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, unsettled(null, platform));
          assert.equal(run.shortFormRefusals.length, 1);
        },
        live,
      );
      assert.equal(w.requests.length, 0);
      const plain = shortForm({ request, reading: unasked });
      await plain.start();
      assert.deepEqual(plain.saved.refusal, unsettled(null, platform));
      assert.deepEqual([plain.effects, plain.saved.plan], [untouched, null]);
    });
  await t.test("a plan that an older build has stored", async () => {
    const saved = persisted(),
      change: Change = { request: "Make a TikTok", reading: () => tiktok(45) };
    await assert.rejects(shortForm(change, { diesAfterCalls: 2 }, saved).start(), {
      code: "fenced",
    });
    assert.ok(saved.plan);
    const last = shortForm(
      { request: "Make a TikTok of about a minute.", reading: unasked },
      {},
      saved,
    );
    await last.start();
    assert.deepEqual(last.saved.refusal, unsettled(null));
    assert.deepEqual([last.requests.length, last.effects], [0, untouched]);
  });
});

const setTo = (
  seconds: number,
  platform = "tiktok",
): Pick<typeof shortFormConfiguration, "shortForm"> => ({
  shortForm: {
    ...shortFormConfiguration.shortForm,
    target: { platform, durationUs: `${seconds}000000` },
  },
});
/** Prose that says something else, that is unclear, or that says nothing. The fields come first. */
const prose = [
  "Make a 61-second Reel. The finished video must be exactly 90 seconds long.",
  "Make a TikTok of about a minute.",
  "Make something about pricing",
  "اصنع ريلز مدته ٦١ ثانية",
];
/** `everywhere` with a target. */
const targeted = (
  seconds: number,
  change: Change,
  check: (w: World) => void,
  live = false,
): Promise<World> =>
  everywhere({ ...change, config: { ...change.config, ...setTo(seconds) } }, check, live);

test("QA-PRELLM-R3-2: a target up to the cap is the video, whatever the text says", async (t) => {
  for (const [n, request] of prose.entries())
    for (const seconds of [45, 60])
      await t.test(`${seconds} s: ${request}`, async () => {
        const w = await targeted(
          seconds,
          { request, reading: () => tiktok(seconds) },
          (run) => {
            assert.deepEqual(run.outcome(), completed);
            assert.deepEqual(plan(run).constraints, tiktok(seconds));
            assert.equal(plan(run).targetDurationUs, `${seconds}000000`);
            assert.deepEqual(plan(run).warning, { call: 1, selectedCall: 1, rejected: null });
          },
          n > 0 || seconds === 60,
        );
        // The model gets the two values apart from the text, and room for no others.
        const [first] = w.requests,
          sent = JSON.parse(first!.messages.at(-1)!.content) as Record<string, unknown>,
          { properties } = first!.format!.schema as {
            properties: Record<string, { enum?: unknown; const?: unknown }>;
          };
        assert.deepEqual(sent.target, { platform: "tiktok", durationSeconds: seconds });
        assert.deepEqual(
          [properties.platform!.enum, properties.durationSeconds!.const],
          [["tiktok"], seconds],
        );
      });
});

test("QA-PRELLM-R3-2: a target above the cap is refused with the cap before any reading", async (t) => {
  for (const [n, request] of [...prose, "Make a 45-second TikTok."].entries())
    await t.test(request, async () => {
      const w = await targeted(
        61,
        { request, reading: () => tiktok(45) },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, cap(61));
          assert.equal(run.shortFormRefusals.length, 1);
        },
        n > 0,
      );
      assert.equal(w.requests.length, 0);
    });
});

test("QA-PRELLM-R3-2: a reading that leaves the target is an invalid reply", async (t) => {
  for (const [name, wrong] of [
    ["another length", tiktok(30)],
    ["no length", tiktok(null)],
    ["another platform", { ...reel, durationSeconds: 45 }],
    ["no platform", { ...tiktok(45), platform: null }],
  ] as const) {
    await t.test(`${name}, twice`, async () => {
      const w = await targeted(
        45,
        { request: prose[2]!, reading: () => wrong },
        (run) => {
          assert.equal(run.outcome().state, "Failed");
          assert.deepEqual(
            [run.saved.plan, run.saved.refusal, run.effects],
            [null, null, untouched],
          );
        },
        name !== "another length",
      );
      assert.ok(w.saved.calls.every((c) => c.outcome === "failed"));
    });
    await t.test(`${name}, then the target`, async () => {
      await targeted(
        45,
        { request: prose[2]!, reading: (n) => (n ? tiktok(45) : wrong) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, tiktok(45));
        },
        name !== "another length",
      );
    });
    await t.test(`${name}, after the warning`, async () => {
      await targeted(
        45,
        { request: prose[2]!, reading: (n) => (n ? wrong : tiktok(45)) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, tiktok(45));
          assert.deepEqual(plan(run).warning, {
            call: 1,
            selectedCall: 0,
            rejected: "reply_invalid",
          });
        },
        name !== "another length",
      );
    });
  }
});

test("QA-PRELLM-R3-2: a stored reading or plan that leaves the target stops the run", async (t) => {
  const change: Change = {
      request: prose[2]!,
      config: setTo(45),
      reading: () => tiktok(45),
    },
    resume = async (saved: Saved, config = change.config!) => {
      const last = shortForm({ ...change, config, reading: unasked }, {}, saved);
      await last.start();
      assert.deepEqual(last.outcome(), failed("PLAN_INVALID"));
      assert.deepEqual([last.requests.length, last.effects], [0, untouched]);
    };
  await t.test("the plan", async () => {
    const saved = persisted();
    await assert.rejects(shortForm(change, { diesAfterCalls: 2 }, saved).start(), {
      code: "fenced",
    });
    // A complete and valid plan, of a run for another length.
    const other = shortForm({ request: "Make a 50-second TikTok.", reading: () => tiktok(50) });
    await other.start();
    saved.plan = {
      ...plan(other),
      provenance: (saved.plan as EditPlanV1_3).provenance,
    };
    await resume(saved);
  });
  await t.test("the reading", async () => {
    const saved = persisted();
    await assert.rejects(shortForm(change, { diesAfterCalls: 1 }, saved).start(), {
      code: "fenced",
    });
    assert.equal(saved.plan, null);
    for (const digest of saved.results.keys()) saved.results.set(digest, tiktok(50));
    await resume(saved);
  });
  await t.test("the target itself", async () => {
    const saved = persisted();
    await assert.rejects(shortForm(change, { diesAfterCalls: 2 }, saved).start(), {
      code: "fenced",
    });
    await resume(saved, setTo(50));
  });
});

test("QA-PRELLM-R3-3: a quoted length asks for nothing, and one outside the quotation counts", async (t) => {
  for (const [request, live] of [
    [`Make a TikTok about the quote "Make a 61-second TikTok".`, false],
    [`Make a 45-second TikTok about the quote "Make a 61-second Reel".`, true],
    ["Make a 45-second TikTok about the quote ‘Don’t make a 61-second Reel’.", true],
    ["اصنع تيك توك مدته ٤٥ ثانية عن مقولة «اصنع ريلز مدته ٦١ ثانية».", true],
  ] as const)
    await t.test(`allowed: ${request}`, async () => {
      const w = await everywhere(
        { request, reading: () => tiktok(45) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, tiktok(45));
        },
        live,
      );
      // The model still reads every character.
      assert.ok(
        w.requests[0]!.messages.at(-1)!.content.includes(JSON.stringify(request).slice(1, -1)),
      );
    });
  for (const [request, refusal] of [
    [`Make a 61-second TikTok about the quote "Make a 45-second Reel".`, cap(61)],
    ["اصنع تيك توك مدته ٦١ ثانية عن مقولة «اصنع ريلز مدته ٤٥ ثانية».", cap(61)],
    [`Make a TikTok about "pricing. The finished video must be exactly 61 seconds long.`, cap(61)],
    [`Make a TikTok. The finished video must be "45 seconds".`, unsettled(null)],
  ] as const)
    await t.test(`refused: ${request}`, async () => {
      await everywhere(
        { request, reading: () => tiktok(45) },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, refusal);
        },
        true,
      );
    });
});
