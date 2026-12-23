/** Compares a run with its stored baseline. Pure. */

export const FLAGGED = Object.freeze(["REGRESSION", "LOST"]);
// Absorbs binary rounding of a difference such as 0.9 - 0.85, never a real change.
const ROUNDING = 1e-9;

export function compareMetric(current, baseline, definition, maxRegression) {
  if (baseline.status !== "MEASURED")
    return { status: current.status === "MEASURED" ? "NEW" : "NOT_AVAILABLE" };
  // A metric that stops being measured hides whatever happened to it.
  if (current.status !== "MEASURED") return { status: "LOST", baseline: baseline.value };
  const delta = current.value - baseline.value,
    worse = definition.direction === "maximize" ? -delta : delta;
  return {
    status: worse > maxRegression + ROUNDING ? "REGRESSION" : "OK",
    baseline: baseline.value,
    delta,
    maxRegression,
  };
}

/** `baseline` is null when none is stored for this suite and planner kind. A changed video, window,
 * request or plan makes an item incomparable: it needs a new baseline, not a verdict. */
export function compareRun(items, baseline, definitions, thresholds) {
  const comparison = {};
  for (const item of items) {
    const before = baseline?.items[item.id];
    comparison[item.id] = Object.fromEntries(
      definitions.map((definition) => {
        const current = item.metrics[definition.id],
          stored = before?.metrics[definition.id];
        if (!before) return [definition.id, { status: "NO_BASELINE" }];
        if (before.identitySha256 !== item.identitySha256)
          return [definition.id, { status: "NOT_COMPARABLE" }];
        if (!stored) return [definition.id, { status: "NEW" }];
        return [
          definition.id,
          compareMetric(
            current,
            stored,
            definition,
            thresholds.metrics[definition.id].maxRegression,
          ),
        ];
      }),
    );
  }
  const flags = items.flatMap((item) =>
    definitions
      .filter((d) => FLAGGED.includes(comparison[item.id][d.id].status))
      .map((d) => ({ itemId: item.id, metricId: d.id, ...comparison[item.id][d.id] })),
  );
  const missingItems = Object.keys(baseline?.items ?? {}).filter(
    (id) => !items.some((item) => item.id === id),
  );
  return { comparison, flags, missingItems };
}

/** What a baseline file keeps from a run. */
export function baselineFrom(report) {
  return {
    schemaVersion: "1.0.0",
    suite: { id: report.suite.id, version: report.suite.version },
    planner: { kind: report.planner.kind, modelId: report.planner.modelId },
    createdFrom: { commit: report.commit.sha, generatedAt: report.generatedAt },
    items: Object.fromEntries(
      report.items.map((item) => [
        item.id,
        {
          identitySha256: item.identitySha256,
          metrics: Object.fromEntries(
            Object.entries(item.metrics).map(([id, { status, value }]) => [id, { status, value }]),
          ),
        },
      ]),
    ),
  };
}
