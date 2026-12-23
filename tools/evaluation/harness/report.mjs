/** One static HTML file: no scripts, no external resources. Pure.
 *
 * Titles, prompts, goals and reasons come from dataset metadata or a model, so every value goes
 * through the `html` tag, which escapes it. Only `html` output is inserted as markup. */
import { createHash } from "node:crypto";
import { FLAGGED } from "./regression.mjs";

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
// Bidi overrides could make a hostile title change how the text next to it reads.
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;
export const escapeHtml = (value) =>
  String(value)
    .replace(/[&<>"']/g, (c) => ENTITIES[c])
    .replace(BIDI, "\ufffd");
class Markup {
  constructor(text) {
    this.text = text;
  }
}
const insert = (value) => {
  if (Array.isArray(value)) return value.map(insert).join("");
  if (value instanceof Markup) return value.text;
  return value === null || value === undefined ? "" : escapeHtml(value);
};
export const html = (strings, ...values) =>
  new Markup(strings.reduce((text, part, i) => text + insert(values[i - 1]) + part));

const STYLE = `
:root{color-scheme:light dark;--text:light-dark(#1c2024,#e8eaed);--muted:light-dark(#575e66,#a5adb6);--line:light-dark(#d5dae0,#3a4149);--panel:light-dark(#f5f7f9,#1d2227);--page:light-dark(#fff,#13161a);--bad:light-dark(#a3180f,#ff9c93);--warn:light-dark(#7a4a00,#f3bd62);--good:light-dark(#0b6235,#77d6a0)}
*{box-sizing:border-box}
body{margin:0 auto;max-width:76rem;padding:1.5rem 1rem 4rem;font:1rem/1.5 system-ui,sans-serif;color:var(--text);background:var(--page)}
h1{font-size:1.6rem;margin:0 0 .25rem}h2{font-size:1.25rem;margin:2.5rem 0 .75rem}h3{font-size:1.05rem;margin:2rem 0 .25rem}
p{margin:.5rem 0;max-width:70ch}a{color:inherit}
code{font-family:ui-monospace,monospace;font-size:.85em;overflow-wrap:anywhere}
.muted{color:var(--muted)}.bad{color:var(--bad);font-weight:600}.warn{color:var(--warn);font-weight:600}.good{color:var(--good)}
.notice{border:1px solid var(--line);border-inline-start:.3rem solid var(--warn);background:var(--panel);padding:.6rem 1rem;margin:1rem 0}
.notice.alert{border-inline-start-color:var(--bad)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1.25rem;margin:1rem 0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.table{overflow:auto;max-inline-size:100%;margin:.75rem 0}
.table:focus-visible{outline:2px solid currentColor;outline-offset:2px}
table{border-collapse:separate;border-spacing:0;font-size:.9rem;min-inline-size:100%}
caption{text-align:start;color:var(--muted);padding-block-end:.4rem}
th,td{text-align:start;vertical-align:top;padding:.45rem .75rem;border-block-end:1px solid var(--line)}
thead th{background:var(--panel);white-space:nowrap}tbody th{font-weight:600;position:sticky;inset-inline-start:0;background:var(--page)}
td.value{font-variant-numeric:tabular-nums;white-space:nowrap}
@media (width < 40rem){dl{grid-template-columns:1fr}dt{margin-block-start:.4rem}}
`;
const styleHash = createHash("sha256").update(STYLE).digest("base64");
// The policy hashes every byte between the tags, so no template may add whitespace there.
const styleElement = new Markup(`<style>${STYLE}</style>`);

export function formatValue(value, unit) {
  if (value === null || value === undefined) return "NOT_AVAILABLE";
  if (unit === "ratio") return value.toFixed(4);
  return unit === "milliseconds" ? `${value.toFixed(1)} ms` : `${value} ${unit}`;
}
const signed = (value, unit) => (value > 0 ? "+" : "") + formatValue(value, unit);
const seconds = (us) => {
  const digits = String(us).padStart(7, "0");
  return `${digits.slice(0, -6)}.${digits.slice(-6, -3)} s`;
};
const ranges = (list) =>
  list.length ? list.map((r) => `${seconds(r.startUs)} to ${seconds(r.endUs)}`).join(", ") : "none";
const VERDICTS = {
  OK: ["Within limit", "good"],
  REGRESSION: ["REGRESSION", "bad"],
  LOST: ["LOST: no longer measured", "bad"],
  NEW: ["New: not in the baseline", "muted"],
  NO_BASELINE: ["No baseline", "muted"],
  NOT_COMPARABLE: ["Not comparable: this video's setup changed", "warn"],
  NOT_AVAILABLE: ["Nothing to compare", "muted"],
};
const verdict = ({ status }) =>
  html`<span class="${VERDICTS[status][1]}">${VERDICTS[status][0]}</span>`;
const table = (caption, head, rows) =>
  html`<div class="table" role="region" aria-label="${caption}" tabindex="0">
    <table>
      <caption>
        ${caption}
      </caption>
      <thead>
        <tr>
          ${head.map((h) => html`<th scope="col">${h}</th>`)}
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </div>`;

const plannerNotice = ({ kind }) =>
  kind === "live"
    ? html`<p class="notice">
        A live model proposed these edits. Its identity is what the operator configured.
      </p>`
    : html`<p class="notice">
        <strong>No language model ran.</strong> The fixture planner replays fixed, hand-written
        plans. These results check the context, plan validation, editing, rendering and scoring
        code. They say nothing about the quality of a model or a prompt.
      </p>`;

function regressions(report) {
  if (!report.baseline)
    return html`<p class="notice">
      No baseline is stored for this suite and planner, so nothing was compared.
    </p>`;
  const definition = (id) => report.definitions.find((d) => d.id === id),
    changed = report.items.filter((item) =>
      Object.values(report.comparison[item.id]).some((c) =>
        ["NOT_COMPARABLE", "NO_BASELINE"].includes(c.status),
      ),
    );
  return html`${
    report.flags.length
      ? html`<p class="notice alert">
            <strong>${report.flags.length} regression(s) above the threshold.</strong>
          </p>
          ${table(
            "Flagged metrics",
            ["Video", "Metric", "Baseline", "Now", "Change", "Limit", "Flag"],
            report.flags.map((flag) => {
              const { name, unit } = definition(flag.metricId),
                now = report.items.find((i) => i.id === flag.itemId).metrics[flag.metricId];
              return html`<tr>
                <th scope="row">${flag.itemId}</th>
                <td>${name}</td>
                <td class="value">${formatValue(flag.baseline, unit)}</td>
                <td class="value">${formatValue(now.value, unit)}</td>
                <td class="value">${flag.delta === undefined ? "" : signed(flag.delta, unit)}</td>
                <td class="value">
                  ${formatValue(report.thresholds.metrics[flag.metricId].maxRegression, unit)}
                </td>
                <td>${verdict(flag)}</td>
              </tr>`;
            }),
          )}`
      : html`<p class="good">No metric regressed above its threshold.</p>`
  }
  ${
    changed.length
      ? html`<p class="notice">
          Not compared, because the baseline has no matching setup:
          ${changed.map((i) => i.id).join(", ")}.
        </p>`
      : ""
  }
  ${
    report.missingItems.length
      ? html`<p class="notice alert">
          In the baseline but not in this run: ${report.missingItems.join(", ")}.
        </p>`
      : ""
  }`;
}

const DETAILS = {
  failure: "failure",
  errorUs: "error (µs)",
  actualUs: "actual (µs)",
  precision: "precision",
  recall: "recall",
  fpUs: "speech removed (µs)",
  fnUs: "silence left (µs)",
  language: "language",
  substitutions: "substitutions",
  deletions: "deletions",
  insertions: "insertions",
  referenceWords: "reference words",
  matchedWords: "matched words",
  coverage: "coverage",
  p95StartErrorMs: "p95 start error (ms)",
  medianEndErrorMs: "median end error (ms)",
  retainedUs: "retained (µs)",
  requiredUs: "required (µs)",
  referenceBasis: "reference",
};
const details = (diagnostics) =>
  Object.entries(DETAILS)
    .filter(([key]) => diagnostics[key] !== undefined && diagnostics[key] !== null)
    .map(([key, label]) => {
      const value = diagnostics[key];
      return `${label}: ${Number.isInteger(value) || typeof value !== "number" ? value : value.toFixed(4)}`;
    })
    .join("; ");

function video(report, item) {
  const { edit } = item;
  return html`<section>
    <h3 id="video-${item.id}">${item.id}</h3>
    <p>${item.title} <span class="muted">(${item.category}, ${item.language})</span></p>
    <dl>
      <dt>Status</dt>
      <dd>
        <span class="${item.status === "COMPLETED" ? "good" : "bad"}">${item.status}</span>
        ${item.detail}
      </dd>
      <dt>Request</dt>
      <dd>${item.request}</dd>
      <dt>Source window</dt>
      <dd>${ranges([item.window])}</dd>
      ${
        edit &&
        html`<dt>Plan goals</dt>
          <dd>${edit.goals.join("; ")}</dd>
          <dt>Steps</dt>
          <dd>${edit.steps.map((s) => s.tool).join(", ")}</dd>
          <dt>Removed from the source</dt>
          <dd>${ranges(edit.removed)}</dd>`
      }
      <dt>Attribution</dt>
      <dd class="muted">${item.attribution}</dd>
    </dl>
    ${table(
      `Metrics of ${item.id}`,
      ["Metric", "Value", "Baseline", "Change", "Limit", "Comparison", "Detail"],
      report.definitions.map((d) => {
        const metric = item.metrics[d.id],
          compared = report.comparison[item.id][d.id];
        return html`<tr>
          <th scope="row">${d.name}</th>
          <td class="value">${formatValue(metric.value, d.unit)}</td>
          <td class="value">
            ${compared.baseline === undefined ? "" : formatValue(compared.baseline, d.unit)}
          </td>
          <td class="value">
            ${compared.delta === undefined ? "" : signed(compared.delta, d.unit)}
          </td>
          <td class="value">
            ${formatValue(report.thresholds.metrics[d.id].maxRegression, d.unit)}
          </td>
          <td>${verdict(compared)}</td>
          <td>${metric.reason} ${details(metric.diagnostics)}</td>
        </tr>`;
      }),
    )}
  </section>`;
}

export function renderReport(report) {
  const { planner, prompt, commit, suite, dataset, environment, thresholds, baseline } = report,
    name = `Evaluation: ${suite.id}`;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta
          http-equiv="Content-Security-Policy"
          content="default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'"
        />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <title>${name}</title>
        ${styleElement}
      </head>
      <body>
        <main>
          <h1>${name}</h1>
          <p>${suite.description}</p>
          ${plannerNotice(planner)}
          <dl>
            <dt>Generated</dt>
            <dd>${report.generatedAt}</dd>
            <dt>Commit</dt>
            <dd>
              <code>${commit.sha}</code>
              ${commit.dirty ? html`<span class="warn">with uncommitted changes</span>` : ""}
            </dd>
            <dt>Planner</dt>
            <dd>${planner.kind}: ${planner.description}</dd>
            <dt>Model</dt>
            <dd>${planner.modelId}, version ${planner.modelVersion} (${planner.evidence})</dd>
            <dt>Prompt</dt>
            <dd>
              ${prompt.id}, version ${prompt.version}, template
              <code>${prompt.templateHash.slice(0, 12)}</code>
            </dd>
            <dt>Suite</dt>
            <dd>${suite.id}, version ${suite.version}</dd>
            <dt>Dataset</dt>
            <dd>${dataset.version} <code>${dataset.sha256.slice(0, 12)}</code></dd>
            <dt>Tools</dt>
            <dd>
              FFmpeg ${environment.ffmpeg}, Node ${environment.node}, renderer
              <code>${environment.renderVersion.slice(0, 12)}</code>
            </dd>
            <dt>Baseline</dt>
            <dd>
              ${
                baseline
                  ? html`${baseline.modelId} from ${baseline.generatedAt}, commit
                      <code>${baseline.commit.slice(0, 12)}</code>`
                  : "none"
              }
            </dd>
            <dt>Thresholds</dt>
            <dd>version ${thresholds.version}</dd>
          </dl>
          <h2>Regressions</h2>
          ${regressions(report)}
          <h2>All videos</h2>
          ${table(
            "Every metric per video. The reason for a missing value is in the video's own table.",
            ["Video", "Status", ...report.definitions.map((d) => d.name)],
            report.items.map(
              (item) =>
                html`<tr>
                  <th scope="row"><a href="#video-${item.id}">${item.id}</a></th>
                  <td class="${item.status === "COMPLETED" ? "good" : "bad"}">${item.status}</td>
                  ${report.definitions.map((d) => {
                    const { value } = item.metrics[d.id],
                      flagged = FLAGGED.includes(report.comparison[item.id][d.id].status);
                    return html`<td
                      class="value ${flagged ? "bad" : value === null ? "muted" : ""}"
                    >
                      ${formatValue(value, d.unit)}${flagged ? " (flagged)" : ""}
                    </td>`;
                  })}
                </tr>`,
            ),
          )}
          ${table(
            "Pooled over the measured videos, as docs/evaluation/METRICS.md defines",
            ["Metric", "Group", "Value", "Measured videos"],
            report.definitions.flatMap((d) => {
              const { groups, measuredVideos, videos } = report.totals[d.id];
              return (groups.length ? groups : [{ group: null, value: null }]).map(
                (g) =>
                  html`<tr>
                    <th scope="row">${d.name}</th>
                    <td>${g.group ?? "all"}</td>
                    <td class="value">${formatValue(g.value, d.unit)}</td>
                    <td class="value">${measuredVideos} of ${videos}</td>
                  </tr>`,
              );
            }),
          )}
          <h2>Videos</h2>
          ${report.items.map((item) => video(report, item))}
          <h2>Metric definitions</h2>
          ${table(
            "Definitions and regression limits",
            ["Metric", "Definition", "Formula", "Better", "Limit", "Why this limit"],
            report.definitions.map(
              (d) =>
                html`<tr>
                  <th scope="row">${d.name}</th>
                  <td>${d.definition}</td>
                  <td>${d.formula}</td>
                  <td>${d.direction === "maximize" ? "higher" : "lower"}</td>
                  <td class="value">
                    ${formatValue(thresholds.metrics[d.id].maxRegression, d.unit)}
                  </td>
                  <td>${thresholds.metrics[d.id].rationale}</td>
                </tr>`,
            ),
          )}
        </main>
      </body>
    </html> `.text;
}
