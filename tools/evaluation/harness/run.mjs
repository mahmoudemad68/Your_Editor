/** Runs every item of a suite and writes the report, metrics, audit trails and outputs. */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { packagedPrompts } from "../../../packages/agent-core/dist/index.js";
import { ffmpegVersion } from "../../../packages/media-core/dist/index.js";
import { writeJson } from "../json.mjs";
import { repositoryRoot } from "../validate.mjs";
import { runAgent } from "./agent.mjs";
import {
  measureAll,
  metricDefinitions,
  poolAll,
  removedRanges,
  retainedRanges,
} from "./metrics.mjs";
import { compareRun } from "./regression.mjs";
import { renderEdit, renderVersion } from "./render.mjs";
import { renderReport } from "./report.mjs";
import {
  itemIdentity,
  requiredContent,
  resolveSource,
  silenceReference,
  sourceProblem,
  wordReference,
} from "./suite.mjs";

const execute = promisify(execFile);

export async function currentCommit() {
  const git = async (...args) =>
    (await execute("git", args, { cwd: repositoryRoot })).stdout.trim();
  return {
    sha: await git("rev-parse", "HEAD"),
    dirty: (await git("status", "--porcelain", "--untracked-files=no")) !== "",
  };
}

/** The Unicode tables of the Python scorer decide WER normalization, so both word metrics use it. */
export function scoreWords(inputs) {
  return new Promise((done, fail) => {
    const child = execFile(
      "python3",
      ["-I", resolve(repositoryRoot, "tools/evaluation/word_scores.py")],
      { timeout: 60_000, maxBuffer: 16_000_000 },
      (error, stdout) =>
        error ? fail(new Error("Word scoring failed")) : done(JSON.parse(stdout)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(inputs));
  });
}
/** Caption words of the edited timeline in source coordinates, against the approved words. */
export async function captionReference(snapshot, sourceId, item, source, dataset) {
  const tracks = (snapshot.captionsV1 ?? []).filter((t) => t.assetId === sourceId);
  if (!tracks.length)
    return {
      available: false,
      reason: "The edited timeline has no captions. The planner's tools cannot add any yet.",
    };
  const { reason, scoped } = wordReference(item, source, dataset);
  if (reason) return { available: false, reason };
  const { gold, predictions, basis } = scoped(
    tracks.flatMap((t) => t.blocks.flatMap((b) => b.lines.flat())),
  );
  return { available: true, basis, scores: await scoreWords({ gold, predictions }) };
}

async function runItem({ suite, item, source, dataset, planner, prompts, directory, startedAt }) {
  const events = [],
    audit = (kind, detail = {}) =>
      events.push({ sequence: events.length + 1, atMs: Date.now() - startedAt, kind, ...detail }),
    // Read before planning, so the references cannot depend on the result.
    references = {
      silence: silenceReference(item, source, dataset),
      requiredContent: requiredContent(source, dataset, startedAt),
    },
    run = {
      language: source.language,
      targetDurationUs: item.targetDurationUs,
      edit: null,
      render: { attempted: false, succeeded: false, reason: "" },
      captions: { available: false, reason: "" },
      ...references,
    };
  let status = "COMPLETED",
    detail = null,
    edit = null;
  const problem = await sourceProblem(source);
  if (problem) {
    status = "SOURCE_UNAVAILABLE";
    detail = problem;
    run.render.reason = `No render was attempted: ${problem}`;
    audit("source_unavailable", { reason: problem });
  } else {
    audit("source_verified", { sha256: source.sha256 });
    await mkdir(directory, { recursive: true });
    const result = await runAgent({ suite, item, source, planner, prompts, audit });
    if (result.stop) {
      status = "PLANNING_STOPPED";
      detail = result.stop;
      run.render.reason = `No render was attempted: planning stopped with ${result.stop}.`;
    } else {
      const snapshot = result.timeline.toSnapshot(),
        sourceId = snapshot.sources[0].id,
        retained = retainedRanges(snapshot, sourceId);
      await writeJson(resolve(directory, "timeline.json"), snapshot);
      run.edit = { retained, removed: removedRanges(item.window, retained) };
      run.captions = await captionReference(snapshot, sourceId, item, source, dataset);
      audit("render_started");
      run.render = await renderEdit(snapshot, source, directory);
      audit("render_finished", run.render);
      if (!run.render.succeeded) {
        status = run.render.attempted ? "RENDER_FAILED" : "RENDER_NOT_RUN";
        detail = run.render.reason;
      }
      edit = {
        goals: result.plan.goals,
        steps: result.plan.steps.map(({ tool, startUs, endUs, atUs }) => ({
          tool,
          startUs,
          endUs,
          atUs,
        })),
        ...run.edit,
      };
    }
  }
  return {
    result: {
      id: item.id,
      title: source.title,
      attribution: source.attribution,
      category: source.category,
      language: source.language,
      sourceSha256: source.sha256,
      window: item.window,
      targetDurationUs: item.targetDurationUs,
      scenario: item.scenario,
      request: suite.scenarios[item.scenario].request,
      identitySha256: itemIdentity(suite, item, source, planner.info.kind),
      status,
      detail,
      edit,
      output: run.render.succeeded
        ? {
            sha256: run.render.sha256,
            sizeBytes: run.render.sizeBytes,
            videoFrames: run.render.videoFrames,
          }
        : null,
      metrics: measureAll(run),
    },
    events,
  };
}

/** `out` must not exist yet: a run never mixes its files with those of another. */
export async function runSuite({
  suite,
  suiteSha256,
  dataset,
  planner,
  thresholds,
  baseline,
  root,
  out,
  commit,
  log = () => {},
}) {
  if (suite.datasetVersion !== dataset.manifest.datasetVersion)
    throw new Error("The suite belongs to another dataset version");
  const startedAt = Date.now(),
    prompts = packagedPrompts(),
    prompt = prompts.load(suite.prompt.id, suite.prompt.version),
    definitions = metricDefinitions(dataset.registry),
    sources = suite.items.map((item) => resolveSource(item, dataset, root));
  await mkdir(resolve(out, ".."), { recursive: true });
  await mkdir(out);
  const items = [];
  for (const [index, item] of suite.items.entries()) {
    const directory = resolve(out, "items", item.id),
      { result, events } = await runItem({
        suite,
        item,
        source: sources[index],
        dataset,
        planner,
        prompts,
        directory,
        startedAt,
      });
    await mkdir(directory, { recursive: true });
    await writeJson(resolve(directory, "audit.json"), {
      schemaVersion: "1.0.0",
      itemId: item.id,
      commit,
      planner: planner.info,
      events,
    });
    items.push(result);
    log(`${item.id}: ${result.status}${result.detail ? ` (${result.detail})` : ""}`);
  }
  const report = {
    schemaVersion: "1.0.0",
    generatedAt: new Date(startedAt).toISOString(),
    commit,
    suite: {
      id: suite.id,
      version: suite.version,
      sha256: suiteSha256,
      description: suite.description,
    },
    dataset: {
      version: dataset.manifest.datasetVersion,
      sha256: dataset.sha256,
      ownerDecisionId: dataset.manifest.ownerDecision?.id ?? null,
    },
    planner: planner.info,
    prompt: { ...suite.prompt, templateHash: prompt.templateHash },
    environment: {
      node: process.version,
      ffmpeg: await ffmpegVersion("ffmpeg", globalThis.AbortSignal.timeout(5000)),
      renderVersion: renderVersion(),
    },
    thresholds: { version: thresholds.version, metrics: thresholds.metrics },
    baseline: baseline && {
      suiteVersion: baseline.suite.version,
      modelId: baseline.planner.modelId,
      ...baseline.createdFrom,
    },
    definitions,
    items,
    totals: poolAll(items),
    ...compareRun(items, baseline, definitions, thresholds),
  };
  await writeJson(resolve(out, "metrics.json"), report);
  await writeFile(resolve(out, "report.html"), renderReport(report), { flag: "wx" });
  return report;
}
/** Why the run needs a person to look at it. Empty when nothing does. */
export function attention(report) {
  const incomplete = report.items.filter((i) => i.status !== "COMPLETED").length;
  return [
    ...(report.flags.length ? [`${report.flags.length} metric regression(s) flagged`] : []),
    ...(incomplete ? [`${incomplete} video(s) did not complete`] : []),
    ...(report.missingItems.length
      ? [`${report.missingItems.length} baseline video(s) missing from the suite`]
      : []),
  ];
}
