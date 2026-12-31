/** QA-PRELLM-R3-2: the target of a run in its configuration and in its frozen context. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LoopConfigurationSchema,
  musicMoods,
  type LoopConfiguration,
  type LoopConfigurationV1_3,
  type RunTarget,
} from "@editagent/schemas";
import { MUSIC_MOODS } from "@editagent/domain";
import { storedTarget, withRunTarget } from "./run-target.js";
import { configuration as highlights } from "./fixtures/loop-world.test.js";
import { shortFormConfiguration } from "./fixtures/short-form-world.test.js";

const target: RunTarget = { platform: "tiktok", durationUs: "45000000" },
  other: RunTarget = { platform: "tiktok", durationUs: "61000000" },
  withTarget = (t: RunTarget): LoopConfiguration => ({
    ...shortFormConfiguration,
    shortForm: { ...shortFormConfiguration.shortForm, target: t },
  });

test("only the admission of a run gives its configuration a target", () => {
  const bound = withRunTarget(shortFormConfiguration, target);
  assert.deepEqual(bound, withTarget(target));
  assert.deepEqual(LoopConfigurationSchema.parse(bound), bound);
  // The same again, as for a repeated request or a resumed run.
  assert.deepEqual(withRunTarget(bound!, target), bound);
  // Without a target nothing changes, not even the object, so its hash is the one from before.
  assert.equal(withRunTarget(shortFormConfiguration, null), shortFormConfiguration);
  assert.equal(withRunTarget(highlights, null), highlights);
  for (const [configuration, stored] of [
    [withTarget(target), null],
    [withTarget(target), other],
    [withTarget(target), { ...target, platform: "shorts" }],
    [highlights, target],
  ] as const)
    assert.equal(withRunTarget(configuration, stored), null);
});

test("QA-414-1: only the mood of the target grants music", () => {
  const musical: RunTarget = { ...target, musicMood: "calm" },
    bound = withRunTarget(shortFormConfiguration, musical) as LoopConfigurationV1_3,
    asking: LoopConfigurationV1_3 = {
      ...shortFormConfiguration,
      requiredCapabilities: [...shortFormConfiguration.requiredCapabilities, "music"],
    };
  assert.deepEqual(bound, {
    ...withTarget(musical),
    requiredCapabilities: asking.requiredCapabilities,
  });
  assert.deepEqual(LoopConfigurationSchema.parse(bound), bound);
  assert.deepEqual(withRunTarget(bound, musical), bound);
  // Whoever opens the session, a configuration cannot ask for music or for another mood.
  for (const [configuration, stored] of [
    [asking, target],
    [asking, musical],
    [asking, null],
    [bound, target],
    [bound, { ...target, musicMood: "epic" }],
    [withTarget(musical), musical],
    [{ ...bound, shortForm: shortFormConfiguration.shortForm }, musical],
  ] as const)
    assert.equal(withRunTarget(configuration, stored), null);
});

test("US-413: only the wish of the target grants B-roll, beside the music", () => {
  const covered: RunTarget = { ...target, broll: true },
    { requiredCapabilities } = shortFormConfiguration,
    bound = withRunTarget(shortFormConfiguration, covered) as LoopConfigurationV1_3,
    asking: LoopConfigurationV1_3 = {
      ...shortFormConfiguration,
      requiredCapabilities: [...requiredCapabilities, "broll"],
    };
  assert.deepEqual(bound, {
    ...withTarget(covered),
    requiredCapabilities: asking.requiredCapabilities,
  });
  assert.deepEqual(LoopConfigurationSchema.parse(bound), bound);
  assert.deepEqual(withRunTarget(bound, covered), bound);
  const both: RunTarget = { ...covered, musicMood: "calm" },
    full = withRunTarget(shortFormConfiguration, both)!;
  assert.deepEqual(full.requiredCapabilities, [...requiredCapabilities, "music", "broll"]);
  assert.deepEqual(LoopConfigurationSchema.parse(full), full);
  assert.deepEqual(withRunTarget(full, both), full);
  // Whoever opens the session, a configuration cannot ask for B-roll.
  for (const [configuration, stored] of [
    [asking, target],
    [asking, covered],
    [asking, null],
    [bound, target],
    [bound, both],
    [full, covered],
    [withTarget(covered), covered],
    [{ ...bound, shortForm: shortFormConfiguration.shortForm }, covered],
  ] as const)
    assert.equal(withRunTarget(configuration, stored), null);
});

test("QA-414-1: the moods of a run are those that the domain can choose by", () => {
  assert.deepEqual([...musicMoods], [...MUSIC_MOODS]);
});

test("a configuration takes no part of a target and no other form of it", () => {
  for (const value of [
    { platform: "tiktok" },
    { durationUs: "45000000" },
    { ...target, durationUs: 45_000_000 },
    { ...target, durationUs: "45500000" },
    { ...target, durationUs: "3601000000" },
    { ...target, platform: "Tik Tok" },
    { ...target, exact: true },
    { ...target, musicMood: null },
    { ...target, musicMood: "loud" },
    { ...target, broll: false },
    { ...target, broll: "true" },
    { ...target, broll: null },
    null,
  ])
    assert.equal(
      LoopConfigurationSchema.safeParse(withTarget(value as unknown as RunTarget)).success,
      false,
    );
});

test("a stored pair is read back whole or not at all", () => {
  assert.equal(storedTarget({}), null);
  assert.equal(storedTarget({ target_platform: null, target_duration_us: null }), null);
  assert.deepEqual(
    storedTarget({ target_platform: "tiktok", target_duration_us: "45000000" }),
    target,
  );
  const musical = { target_platform: "tiktok", target_duration_us: "45000000" };
  assert.deepEqual(storedTarget({ ...musical, target_music_mood: "calm" }), {
    ...target,
    musicMood: "calm",
  });
  assert.deepEqual(Object.keys(storedTarget({ ...musical, target_music_mood: null })!), [
    "platform",
    "durationUs",
  ]);
  assert.throws(() => storedTarget({ ...musical, target_music_mood: "loud" }));
  assert.throws(() => storedTarget({ target_music_mood: "calm" }));
  assert.deepEqual(storedTarget({ ...musical, target_broll: true }), { ...target, broll: true });
  assert.deepEqual(storedTarget({ ...musical, target_broll: null }), target);
  assert.throws(() => storedTarget({ ...musical, target_broll: false }));
  assert.throws(() => storedTarget({ target_broll: true }));
  assert.throws(() => storedTarget({ target_platform: "tiktok", target_duration_us: null }));
  assert.throws(() => storedTarget({ target_platform: null, target_duration_us: "45000000" }));
});
