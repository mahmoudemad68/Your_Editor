import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentStepEventSchema } from "@editagent/schemas";
import type { AgentRunEvent } from "../../agent-run-contract";
import { COMPLETED_STREAM, runEvent, UNPLANNED_STREAM } from "../../agent-run-test-fixture";
import { applyRunEvent, type RunStep } from "./run-steps";

const fold = (events: readonly AgentRunEvent[]) =>
  events
    .reduce<readonly RunStep[]>(applyRunEvent, [])
    .map((step) => `${step.stage ?? step.kind}:${step.status}`);

test("the fixture streams match the published event schema", () => {
  for (const event of [...COMPLETED_STREAM, ...UNPLANNED_STREAM])
    assert.ok(AgentStepEventSchema.safeParse(event).success, event.kind);
});

test("a rendered run folds starts and results into one step each", () => {
  assert.deepEqual(fold(COMPLETED_STREAM), [
    "accepted:completed",
    "Observing:completed",
    "Planning:completed",
    "model:completed",
    "plan:completed",
    "Executing:completed",
    "tool:completed",
    "Rendering:completed",
    "render:completed",
    "Evaluating:completed",
  ]);
});

test("a render is settled only by the state that follows it", () => {
  const rendering = COMPLETED_STREAM.slice(0, 12);
  assert.equal(fold(rendering).at(-1), "render:running");
  assert.equal(fold([...rendering, runEvent(13, "Failed", "transition")]).at(-1), "render:failed");
});

test("a failed or cancelled run settles the step it stopped in", () => {
  assert.deepEqual(fold(UNPLANNED_STREAM), [
    "accepted:completed",
    "Observing:completed",
    "Planning:failed",
  ]);
  const cancelled = [...UNPLANNED_STREAM.slice(0, 3), runEvent(4, "Cancelled", "transition")];
  assert.equal(fold(cancelled).at(-1), "Planning:cancelled");
});
