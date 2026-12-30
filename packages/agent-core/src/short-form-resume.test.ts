/** QA-PRELLM-1, 3, R2-2, R2-3, R3-2 and R4-2: a short-form run that was warned about the remembered
 * style, stopped at any point and resumed, does exactly what a run that never stopped does. Its platform
 * and its length are those of its fields, and without the fields it does nothing at all. The replies are
 * synthetic, on the harness of `fixtures/loop-world.test.ts`. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CreativeMemoryChange } from "@editagent/domain";
import {
  RunProblemSchema,
  runProblem,
  type EditPlanV1_3,
  type ModelAuditV1,
  type ShortFormReading,
} from "@editagent/schemas";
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
  targetOf,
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
  // A run without its two fields stops before it has one.
  context: w.saved.context?.sha256 ?? null,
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
  const fit: ShortFormReading = { ...reel, framing: "fit" };
  for (const [name, second, warning] of [
    ["a malformed reply", "It is a Reel.", { call: 1, selectedCall: 0, rejected: "reply_invalid" }],
    ["a changed reading", fit, { call: 1, selectedCall: 1, rejected: null }],
    ["the same reading", reel, { call: 1, selectedCall: 1, rejected: null }],
    [
      "a reading for another platform",
      { ...reel, platform: "square" },
      { call: 1, selectedCall: 0, rejected: "reply_invalid" },
    ],
  ] as const)
    await t.test(name, async () => {
      const change: Change = { config: smallest, reading: (n) => (n ? second : reel) },
        control = shortForm(change, { memory: await wide() });
      await control.start();
      assert.deepEqual(control.outcome(), completed);
      assert.deepEqual(plan(control).warning, warning);
      assert.deepEqual(plan(control).constraints, second === fit ? fit : reel);
      assert.equal(plan(control).output.aspect, "9:16");
      assert.deepEqual(purposes(control), [
        ["reading", "succeeded"],
        ["warning", warning.rejected ? "failed" : "succeeded"],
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

test("QA-PRELLM-3: a refused or broken first plan still ends the run", async (t) => {
  await t.test("the source is shorter than the target", async () => {
    const w = shortForm({ reading: { durationSeconds: 90 } }, { memory: await wide() });
    await w.start();
    assert.deepEqual(w.outcome(), failed("CAPABILITY_UNAVAILABLE"));
    assert.equal(w.refusals[0]!.code, "source_too_short");
    assert.equal(w.refusals[0]!.requestedDurationUs, "90000000");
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
        return n ? { ...reel, framing: "fit" } : reel;
      };
      w = shortForm({ reading }, { memory: await wide() });
      await w.start();
      assert.deepEqual(w.outcome(), { state: "Failed", planningStop: stop });
      assert.equal(w.requests.length, 2);
      assert.equal(w.saved.plan, null);
      assert.deepEqual(w.effects, untouched);
    });
});

const tiktok = (durationSeconds: number): ShortFormReading => ({
  ...reel,
  platform: "tiktok",
  durationSeconds,
});
const targetOfSeconds = (seconds: number) => targetOf(tiktok(seconds));
const cap = (seconds: number) => ({
  code: "duration_above_cap",
  platform: "tiktok",
  requestedDurationUs: `${seconds}000000`,
  maximumDurationUs: "60000000",
});
const unset = {
  code: "target_required",
  platform: null,
  requestedDurationUs: null,
  maximumDurationUs: null,
};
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

/** Prose about a length that no fields confirm. The first three are the requests of QA-PRELLM-R4-2. */
const agreed = [
  "Make a TikTok about pricing. Match the reference clip's duration.",
  "Make a TikTok about pricing. The finished video must be the length we agreed on.",
  "اصنع تيك توك عن التسعير. يجب أن تكون مدة الفيديو مثل مدة المقطع المرجعي.",
];
const overlong = [
  "Make a 61-second TikTok.",
  "Make a TikTok about pricing. The finished video must be exactly 61 seconds long.",
  "اصنع تيك توك مدته ٦١ ثانية",
  "اصنع تيك توك مدته دقيقة وثانية",
];
/** Text that states a length which fits, that is unclear, that quotes one, or that says nothing. */
const other = [
  "Make a 45-second TikTok.",
  "Make a 45 to 61-second TikTok.",
  `Make a TikTok about the quote "Make a 61-second TikTok".`,
  "Make something about pricing",
];
const refusesUnset = (run: World, asked: number) => {
  assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
  assert.deepEqual(run.saved.refusal, unset);
  assert.equal(run.shortFormRefusals.length, 1);
  assert.equal(run.requests.length, asked);
  assert.deepEqual(run.effects, untouched);
};

test("QA-PRELLM-R4-2: without the two fields nothing is asked, edited, rendered or remembered", async (t) => {
  for (const [n, request] of [...agreed, ...overlong, ...other].entries())
    await t.test(request, async () => {
      const w = await everywhere(
        { request, target: null, reading: unasked },
        (run) => refusesUnset(run, 0),
        n > 0,
      );
      assert.deepEqual([w.saved.calls, w.saved.plan, w.saved.context], [[], null, null]);
      const plain = shortForm({ request, target: null, reading: unasked });
      await plain.start();
      refusesUnset(plain, 0);
    });
  await t.test("the refusal is one that a client can show", () => {
    const parsed = RunProblemSchema.parse(runProblem(unset as Parameters<typeof runProblem>[0]));
    assert.match(JSON.stringify(parsed), /targetPlatform and targetDurationUs/);
  });
});

test("QA-PRELLM-R4-2: a run from before the fields goes no further, wherever it stopped", async (t) => {
  for (const request of [agreed[0]!, overlong[0]!])
    for (const [name, death, plans] of [
      ["after a reading", { diesAfterCalls: 1 }, false],
      ["after the warning", { diesAfterCalls: 2 }, false],
      ["before its plan", { diesBeforePlan: true }, false],
      ["after a complete plan", { diesAfterCalls: 3 }, true],
    ] as const)
      await t.test(`${name}: ${request}`, async () => {
        const memory = await wide(),
          saved = persisted(),
          change: Change = {
            request,
            config: { requiredCapabilities: recording },
            reading: () => tiktok(45),
          },
          /** What the older build did, which read the platform and the length in the text. */
          before = shortForm(
            { ...change, target: targetOfSeconds(45) },
            { memory, ...death },
            saved,
          );
        await assert.rejects(before.start(), { code: "fenced" });
        assert.equal(saved.plan !== null, plans);
        const calls = structuredClone(saved.calls),
          resumed: Change = { ...change, target: null, reading: unasked };
        // The worker is lost once more before it can say so.
        const lost = shortForm(resumed, { memory, diesBeforeStop: true }, saved);
        await assert.rejects(lost.start(), { code: "fenced" });
        const last = shortForm(resumed, { memory }, saved);
        await last.start();
        refusesUnset(last, 0);
        assert.equal(lost.requests.length, 0);
        assert.deepEqual(lost.effects, untouched);
        assert.deepEqual(saved.calls, calls);
        assert.equal(memory.rows.length, 1);
      });
  await t.test("a stop that its ledger holds stays the reason", async () => {
    const saved = persisted(),
      down = shortForm(
        {
          target: targetOfSeconds(45),
          reading: () => {
            throw new ProviderError("refused");
          },
        },
        { diesAfterCalls: 1 },
        saved,
      );
    await assert.rejects(down.start(), { code: "fenced" });
    const last = shortForm({ target: null, reading: unasked }, {}, saved);
    await last.start();
    assert.deepEqual(last.outcome(), failed("PROVIDER_REFUSED"));
    assert.deepEqual([last.saved.refusal, last.effects], [null, untouched]);
  });
});

test("QA-PRELLM-R4-2: with the fields the run has their platform and length, whatever the text says", async (t) => {
  for (const [n, request] of [...agreed, ...overlong, ...other].entries())
    for (const seconds of [45, 60])
      await t.test(`${seconds} s: ${request}`, async () => {
        const target = targetOfSeconds(seconds),
          w = await everywhere(
            { request, target, reading: () => tiktok(seconds) },
            (run) => {
              assert.deepEqual(run.outcome(), completed);
              assert.deepEqual(run.saved.refusal, null);
              assert.deepEqual(plan(run).constraints, tiktok(seconds));
              assert.equal(plan(run).targetDurationUs, target.durationUs);
              assert.deepEqual(plan(run).warning, { call: 1, selectedCall: 1, rejected: null });
            },
            n > 0 || seconds === 60,
          ),
          duration = Number(w.timeline().composition.durationUs) / 1e6;
        assert.ok(Math.abs(duration - seconds) <= seconds / 10, `${duration} s`);
        // The model gets the two values apart from the text, and room for no others. The text itself
        // is sent as it was written.
        const [first] = w.requests,
          content = first!.messages.at(-1)!.content,
          { properties } = first!.format!.schema as {
            properties: Record<string, { enum?: unknown; const?: unknown }>;
          };
        assert.deepEqual((JSON.parse(content) as { target: unknown }).target, {
          platform: "tiktok",
          durationSeconds: seconds,
        });
        assert.deepEqual(
          [properties.platform!.enum, properties.durationSeconds!.const],
          [["tiktok"], seconds],
        );
        assert.ok(content.includes(JSON.stringify(request).slice(1, -1)));
      });
});

test("QA-PRELLM-R3-2: a target above the cap is refused with the cap before any reading", async (t) => {
  for (const [n, request] of [...agreed, ...overlong, ...other].entries())
    await t.test(request, async () => {
      await everywhere(
        { request, target: targetOfSeconds(61), reading: unasked },
        (run) => {
          assert.deepEqual(run.outcome(), failed("CAPABILITY_UNAVAILABLE"));
          assert.deepEqual(run.saved.refusal, cap(61));
          assert.equal(run.shortFormRefusals.length, 1);
          assert.equal(run.requests.length, 0);
        },
        n > 0,
      );
    });
});

test("QA-PRELLM-R3-2: a reading that leaves the target is an invalid reply", async (t) => {
  const target = targetOfSeconds(45),
    request = "Make something about pricing";
  for (const [name, wrong] of [
    ["another length", tiktok(30)],
    ["a length above the cap", tiktok(61)],
    ["no length", { ...tiktok(45), durationSeconds: null }],
    ["another platform", { ...reel, durationSeconds: 45 }],
    ["no platform", { ...tiktok(45), platform: null }],
  ] as const) {
    const live = name !== "another length";
    await t.test(`${name}, twice`, async () => {
      const w = await everywhere(
        { request, target, reading: () => wrong },
        (run) => {
          assert.equal(run.outcome().state, "Failed");
          assert.deepEqual(
            [run.saved.plan, run.saved.refusal, run.effects],
            [null, null, untouched],
          );
        },
        live,
      );
      assert.ok(w.saved.calls.every((c) => c.outcome === "failed"));
    });
    await t.test(`${name}, then the target`, async () => {
      await everywhere(
        { request, target, reading: (n) => (n ? tiktok(45) : wrong) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, tiktok(45));
        },
        live,
      );
    });
    await t.test(`${name}, after the warning`, async () => {
      await everywhere(
        { request, target, reading: (n) => (n ? wrong : tiktok(45)) },
        (run) => {
          assert.deepEqual(run.outcome(), completed);
          assert.deepEqual(plan(run).constraints, tiktok(45));
          assert.deepEqual(plan(run).warning, {
            call: 1,
            selectedCall: 0,
            rejected: "reply_invalid",
          });
        },
        live,
      );
    });
  }
});

test("QA-PRELLM-R3-2: a stored reading or plan that leaves the target stops the run", async (t) => {
  const change: Change = {
      request: "Make something about pricing",
      target: targetOfSeconds(45),
      reading: () => tiktok(45),
    },
    resume = async (saved: Saved, target = change.target!) => {
      const last = shortForm({ ...change, target, reading: unasked }, {}, saved);
      await last.start();
      assert.deepEqual(last.outcome(), failed("PLAN_INVALID"));
      assert.deepEqual([last.requests.length, last.effects], [0, untouched]);
    },
    stopped = async (diesAfterCalls: number) => {
      const saved = persisted();
      await assert.rejects(shortForm(change, { diesAfterCalls }, saved).start(), {
        code: "fenced",
      });
      assert.equal(saved.plan !== null, diesAfterCalls > 1);
      return saved;
    };
  await t.test("the plan", async () => {
    const saved = await stopped(2),
      // A complete and valid plan, of a run for another length.
      longer = shortForm({
        ...change,
        target: targetOfSeconds(50),
        reading: () => tiktok(50),
      });
    await longer.start();
    saved.plan = { ...plan(longer), provenance: (saved.plan as EditPlanV1_3).provenance };
    await resume(saved);
  });
  await t.test("the reading", async () => {
    const saved = await stopped(1);
    for (const digest of saved.results.keys()) saved.results.set(digest, tiktok(50));
    await resume(saved);
  });
  await t.test("the target itself", async () => {
    await resume(await stopped(2), targetOfSeconds(50));
  });
});
