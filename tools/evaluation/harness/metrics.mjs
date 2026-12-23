/** Metrics of one evaluated video. Pure: no files, clocks or processes. Media time stays in
 * integer microseconds (ADR-008); only the final ratio is a JavaScript number.
 *
 * Each entry of METRICS computes one video and pools several. docs/evaluation/harness.md explains
 * how to add one. */
import { intervalDuration, overlapIntervals, rangeUnion } from "../../audio/interval-metrics.mjs";
import { aggregate as poolSilence } from "../../vad/evaluate.mjs";

const measured = (value, diagnostics = {}) => ({ status: "MEASURED", value, diagnostics });
/** A missing input gives no score and says which input. It is never zero. */
export const notAvailable = (reason, diagnostics = {}) => ({
  status: "NOT_AVAILABLE",
  value: null,
  reason,
  diagnostics,
});

const encode = (ranges) => ranges.map((r) => ({ startUs: String(r.start), endUs: String(r.end) }));
export const divide = (part, whole) => (whole === 0n ? null : Number(part) / Number(whole));
const total = (parts, key) => parts.reduce((n, p) => n + BigInt(p.diagnostics[key]), 0n);

/** Source ranges that the edited timeline still plays. Playback is 1:1, so the in and out points
 * are the output-to-source mapping. */
export function retainedRanges(snapshot, sourceId) {
  return encode(
    rangeUnion(
      snapshot.tracks
        .flatMap((track) => track.clips)
        .filter((clip) => clip.kind === "video" && clip.sourceId === sourceId)
        .map((clip) => ({ startUs: clip.inPoint, endUs: clip.outPoint })),
    ),
  );
}
/** Source ranges of the window that the edit actually took out. */
export function removedRanges(window, retained) {
  return overlapIntervals(retained, [window]).fn;
}

/** A median of integer microseconds, in milliseconds. An even count takes the middle two. */
export function medianMs(valuesUs) {
  if (!valuesUs.length) return null;
  const sorted = [...valuesUs].sort((a, b) => a - b),
    middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] / 1000 : (sorted[middle - 1] + sorted[middle]) / 2000;
}
/** Nearest rank, so the result is an error that occurred. */
export function p95Ms(valuesUs) {
  if (!valuesUs.length) return null;
  return [...valuesUs].sort((a, b) => a - b)[Math.ceil(valuesUs.length * 0.95) - 1] / 1000;
}

function renderSuccess(run) {
  const { render } = run;
  if (!render.attempted) return notAvailable(render.reason);
  return measured(render.succeeded ? 1 : 0, {
    attempted: 1,
    succeeded: render.succeeded ? 1 : 0,
    backend: render.backend,
    ...(render.succeeded ? {} : { failure: render.reason }),
  });
}

function durationAccuracy(run) {
  if (!run.render.succeeded)
    return notAvailable(
      run.render.attempted ? "The render failed, so there is no output." : run.render.reason,
    );
  const target = BigInt(run.targetDurationUs),
    actual = BigInt(run.render.durationUs),
    error = actual > target ? actual - target : target - actual;
  return measured(error >= target ? 0 : divide(target - error, target), {
    targetUs: String(target),
    actualUs: String(actual),
    errorUs: String(error),
  });
}

function silenceRemoval(run) {
  if (!run.edit) return notAvailable("No edit was applied, so nothing was removed.");
  if (!run.silence.available) return notAvailable(run.silence.reason);
  const { scope, gold, predictions, basis } = run.silence.inputs(run.edit.removed),
    ranges = overlapIntervals(predictions, gold),
    scores = poolSilence([
      {
        tpUs: String(intervalDuration(ranges.tp)),
        fpUs: String(intervalDuration(ranges.fp)),
        fnUs: String(intervalDuration(ranges.fn)),
      },
    ]),
    speechUs = intervalDuration([scope]) - intervalDuration(encode(rangeUnion(gold)));
  return measured(scores.f1, {
    ...scores,
    speechUs: String(speechUs),
    speechRemovalRate: divide(BigInt(scores.fpUs), speechUs),
    noSilence: gold.length === 0,
    referenceBasis: basis,
  });
}

const captionInput = (run) => {
  if (!run.edit) return notAvailable("No edit was applied, so there are no captions.");
  if (!run.captions.available) return notAvailable(run.captions.reason);
  const { scores } = run.captions;
  return scores.referenceWords === 0
    ? notAvailable("The reference has no words in scope.", { insertions: scores.insertions })
    : null;
};
function captionWer(run) {
  const missing = captionInput(run);
  if (missing) return missing;
  const { substitutions, deletions, insertions, referenceWords, unicodeVersion } =
    run.captions.scores;
  return measured((substitutions + deletions + insertions) / referenceWords, {
    language: run.language,
    substitutions,
    deletions,
    insertions,
    referenceWords,
    unicodeVersion,
    referenceBasis: run.captions.basis,
  });
}
function captionSync(run) {
  const missing = captionInput(run);
  if (missing) return missing;
  const { matchedWords, referenceWords, startErrorsUs, endErrorsUs } = run.captions.scores,
    diagnostics = {
      language: run.language,
      matchedWords,
      referenceWords,
      coverage: matchedWords / referenceWords,
      p95StartErrorMs: p95Ms(startErrorsUs),
      medianEndErrorMs: medianMs(endErrorsUs),
      referenceBasis: run.captions.basis,
      startErrorsUs,
    };
  return matchedWords
    ? measured(medianMs(startErrorsUs), diagnostics)
    : notAvailable("No caption word matches the reference.", diagnostics);
}

function contentRetention(run) {
  if (!run.edit) return notAvailable("No edit was applied, so nothing was retained.");
  if (!run.requiredContent.available) return notAvailable(run.requiredContent.reason);
  const { tp, fn } = overlapIntervals(run.edit.retained, run.requiredContent.spans),
    retainedUs = intervalDuration(tp),
    requiredUs = retainedUs + intervalDuration(fn);
  return measured(divide(retainedUs, requiredUs), {
    retainedUs: String(retainedUs),
    requiredUs: String(requiredUs),
    lost: fn,
  });
}

const single = (value, diagnostics) => [{ group: null, value, diagnostics }];
const byLanguage = (parts, pool) =>
  [...new Set(parts.map((p) => p.diagnostics.language))].sort().map((language) => ({
    group: language,
    ...pool(parts.filter((p) => p.diagnostics.language === language)),
  }));
const sum = (parts, key) => parts.reduce((n, p) => n + p.diagnostics[key], 0);

/** `registry` metrics are defined in docs/evaluation/metrics.json. A metric that the dataset
 * registry does not have carries its own definition here. */
export const METRICS = Object.freeze([
  {
    id: "render_success_rate",
    registry: true,
    measure: renderSuccess,
    pool: (parts) => {
      const succeeded = sum(parts, "succeeded"),
        attempted = sum(parts, "attempted");
      return single(succeeded / attempted, { succeeded, attempted });
    },
  },
  {
    id: "duration_accuracy",
    registry: false,
    definition: {
      name: "Duration accuracy",
      definition:
        "How close the measured duration of the rendered file is to the requested duration.",
      formula: "accuracy = max(0, 1 - abs(actualUs - targetUs) / targetUs)",
      unit: "ratio",
      direction: "maximize",
    },
    measure: durationAccuracy,
    pool: (parts) => {
      const target = total(parts, "targetUs"),
        error = total(parts, "errorUs");
      return single(error >= target ? 0 : divide(target - error, target), {
        targetUs: String(target),
        errorUs: String(error),
      });
    },
  },
  {
    id: "silence_removal_accuracy",
    registry: true,
    measure: silenceRemoval,
    pool: (parts) => {
      const scores = poolSilence(parts.map((p) => p.diagnostics));
      return single(scores.f1, scores);
    },
  },
  {
    id: "caption_wer",
    registry: true,
    measure: captionWer,
    pool: (parts) =>
      byLanguage(parts, (group) => {
        const errors =
            sum(group, "substitutions") + sum(group, "deletions") + sum(group, "insertions"),
          referenceWords = sum(group, "referenceWords");
        return { value: errors / referenceWords, diagnostics: { errors, referenceWords } };
      }),
  },
  {
    id: "caption_sync_error",
    registry: true,
    measure: captionSync,
    pool: (parts) =>
      byLanguage(parts, (group) => {
        const errors = group.flatMap((p) => p.diagnostics.startErrorsUs);
        return {
          value: medianMs(errors),
          diagnostics: {
            matchedWords: errors.length,
            coverage: errors.length / sum(group, "referenceWords"),
            p95StartErrorMs: p95Ms(errors),
          },
        };
      }),
  },
  {
    id: "content_retention",
    registry: true,
    measure: contentRetention,
    pool: (parts) => {
      const retained = total(parts, "retainedUs"),
        required = total(parts, "requiredUs");
      return single(divide(retained, required), {
        retainedUs: String(retained),
        requiredUs: String(required),
      });
    },
  },
]);

/** The published name, unit and direction of every metric, from the registry where it has them. */
export function metricDefinitions(registry) {
  return METRICS.map((metric) => {
    const source = metric.registry
      ? registry.metrics.find((m) => m.id === metric.id)
      : metric.definition;
    if (!source) throw new Error(`Metric ${metric.id} is not in the evaluation registry`);
    const { name, definition, formula, unit, direction } = source;
    return { id: metric.id, name, definition, formula, unit, direction };
  });
}
export const measureAll = (run) =>
  Object.fromEntries(METRICS.map((metric) => [metric.id, metric.measure(run)]));
/** Pools only what was measured, and says how many videos that was. */
export function poolAll(items) {
  return Object.fromEntries(
    METRICS.map((metric) => {
      const parts = items
        .map((item) => item.metrics[metric.id])
        .filter((m) => m.status === "MEASURED");
      return [
        metric.id,
        {
          measuredVideos: parts.length,
          videos: items.length,
          groups: parts.length ? metric.pool(parts) : [],
        },
      ];
    }),
  );
}
