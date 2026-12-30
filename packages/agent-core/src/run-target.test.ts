/** QA-PRELLM-R3-2: the target of a run in its configuration and in its frozen context. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LoopConfigurationSchema,
  type LoopConfiguration,
  type RunTarget,
} from "@editagent/schemas";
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

test("a configuration takes no part of a target and no other form of it", () => {
  for (const value of [
    { platform: "tiktok" },
    { durationUs: "45000000" },
    { ...target, durationUs: 45_000_000 },
    { ...target, durationUs: "45500000" },
    { ...target, durationUs: "3601000000" },
    { ...target, platform: "Tik Tok" },
    { ...target, exact: true },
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
  assert.throws(() => storedTarget({ target_platform: "tiktok", target_duration_us: null }));
  assert.throws(() => storedTarget({ target_platform: null, target_duration_us: "45000000" }));
});
