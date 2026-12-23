import assert from "node:assert/strict";

const counter = (value) => Number.isSafeInteger(value) && value >= 0;

/** Returns why one step's telemetry fails the proof, or null when it proves there was no OOM. */
function stepProblem(evidence) {
  const { oom, oomKill, oomKilledFlag } = evidence ?? {};
  // A positive signal is reported even when another source could not be read.
  if (oom > 0 || oomKill > 0 || oomKilledFlag === true)
    return `out of memory (oom=${oom}, oomKill=${oomKill}, oomKilledFlag=${oomKilledFlag})`;
  const missing = Object.entries({
    oom: counter(oom),
    oomKill: counter(oomKill),
    oomKilledFlag: typeof oomKilledFlag === "boolean",
  }).filter(([, readable]) => !readable);
  return missing.length
    ? `telemetry missing or unreadable (${missing.map(([name]) => name).join(", ")})`
    : null;
}

/**
 * Production render proof gate: the coordinator must never have run out of memory (#152).
 * `records` holds one `{ step, evidence }` per recorded step. Other unavailable sources, such as
 * the kernel journal, are diagnosis only and do not matter here. The message carries no raw
 * command output; the COORDINATOR_MEMORY log lines hold the detail.
 */
export function assertCoordinatorMemory(records) {
  assert.ok(records.length > 0, "Render coordinator memory telemetry was never recorded");
  const problems = records.flatMap(({ step, evidence }) => {
    const problem = stepProblem(evidence);
    return problem ? [`${step}: ${problem}`] : [];
  });
  assert.ok(
    problems.length === 0,
    "Render coordinator memory check failed (counters are cumulative, so the first step listed " +
      `is where it began): ${problems.join("; ")}`,
  );
}
