import assert from "node:assert/strict";
import { test } from "node:test";
import { instant, userId } from "@editagent/domain";
import { SPEECH_LIMITS, SpeechBudget, SpeechLimited } from "./speech-budget.js";

const user = (n: number) => userId(`018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`);
function setup() {
  let now = 1_000_000n;
  const budget = new SpeechBudget({ now: () => instant(now) });
  /** The seconds to wait, or null after a place was taken and given back. */
  const refusal = (actor: number) => {
    try {
      budget.enter(user(actor))();
      return null;
    } catch (error) {
      assert.ok(error instanceof SpeechLimited);
      return error.retryAfterSeconds;
    }
  };
  return { budget, refusal, wait: (ms: bigint) => (now += ms) };
}

test("one user holds a few places, and gets each of them back once", () => {
  const { budget, refusal } = setup();
  const leave = Array.from({ length: SPEECH_LIMITS.active }, () => budget.enter(user(1)));
  assert.equal(refusal(1), 1);
  assert.equal(refusal(2), null, "the others are not held up");
  leave[0]!();
  leave[0]!();
  leave.push(budget.enter(user(1)));
  assert.equal(refusal(1), 1, "a place that was given back twice counts once");
  for (const each of leave) each();
  assert.equal(refusal(1), null);
});

test("all users together hold a limited number of places", () => {
  const { budget, refusal } = setup();
  const leave = Array.from({ length: SPEECH_LIMITS.shared }, (_, n) => budget.enter(user(n + 1)));
  assert.equal(refusal(100), 1);
  leave[3]!();
  assert.equal(refusal(100), null);
});

test("a user has a number of requests a minute, and is told when the next one is free", () => {
  const { budget, refusal, wait } = setup();
  for (let n = 0; n < SPEECH_LIMITS.perMinute; n++) {
    assert.equal(refusal(1), null);
    if (n === 0) wait(10_500n);
  }
  assert.equal(refusal(1), 50);
  assert.equal(refusal(2), null);
  wait(49_500n);
  assert.equal(refusal(1), null);
  assert.equal(refusal(1), 11);
  // Without a place the minute is not used up.
  wait(60_000n);
  const leave = Array.from({ length: SPEECH_LIMITS.active }, () => budget.enter(user(1)));
  for (let n = 0; n < 100; n++) assert.equal(refusal(1), 1);
  for (const each of leave) each();
  assert.equal(refusal(1), null);
});
