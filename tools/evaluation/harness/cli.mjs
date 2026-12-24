/** Evaluation harness (US-320). See docs/evaluation/harness.md. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { jsonBytes } from "../json.mjs";
import { repositoryRoot } from "../validate.mjs";
import { createPlanner } from "./planners.mjs";
import { baselineFrom } from "./regression.mjs";
import { attention, currentCommit, runSuite } from "./run.mjs";
import {
  baselinePath,
  checkDocument,
  loadBaseline,
  loadSuite,
  loadThresholds,
  loadValidDataset,
} from "./suite.mjs";

const USAGE = `Usage:
  pnpm evaluation:harness run --suite NAME_OR_FILE [--root DATASET_DIRECTORY] [--out NEW_DIRECTORY]
  pnpm evaluation:harness baseline --from METRICS_JSON [--out FILE]

run exits with 0 when every video completed without a flagged regression, 3 when the report needs
attention, and 1 when the harness itself failed.`;
const say = (line) => process.stdout.write(`${line}\n`);

async function run(options) {
  if (!options.suite) throw new Error(USAGE);
  const { suite, sha256 } = loadSuite(options.suite),
    planner = createPlanner(process.env, suite),
    stamp = new Date().toISOString().replace(/[:.]/g, "-"),
    out = resolve(options.out ?? `.local/evaluation-harness/${suite.id}-${stamp}`);
  say(`Planner: ${planner.info.kind} (${planner.info.modelId}@${planner.info.modelVersion})`);
  const report = await runSuite({
      suite,
      suiteSha256: sha256,
      dataset: loadValidDataset(),
      planner,
      thresholds: loadThresholds(),
      baseline: loadBaseline(suite.id, planner.info.kind),
      root: options.root ? resolve(options.root) : null,
      out,
      commit: await currentCommit(),
      log: say,
    }),
    reasons = attention(report);
  say(`Report: ${resolve(out, "report.html")}`);
  if (!report.baseline) say("No baseline is stored for this suite and planner: nothing compared.");
  for (const flag of report.flags) say(`${flag.status}: ${flag.itemId} ${flag.metricId}`);
  say(reasons.length ? `Needs attention: ${reasons.join("; ")}` : "No regression flagged.");
  return reasons.length ? 3 : 0;
}

async function baseline(options) {
  if (!options.from) throw new Error(USAGE);
  const report = JSON.parse(await readFile(resolve(options.from), "utf8")),
    incomplete = report.items.filter((i) => i.status !== "COMPLETED");
  if (incomplete.length)
    throw new Error(`Not a baseline: ${incomplete.map((i) => i.id).join(", ")} did not complete`);
  if (report.commit.dirty) throw new Error("Not a baseline: the run had uncommitted changes");
  const document = checkDocument("baseline", baselineFrom(report)),
    file = options.out
      ? resolve(options.out)
      : baselinePath(document.suite.id, document.planner.kind);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, await jsonBytes(document));
  say(`Baseline: ${relative(repositoryRoot, file)}. Review the diff before you commit it.`);
  return 0;
}

export async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      suite: { type: "string" },
      root: { type: "string" },
      out: { type: "string" },
      from: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length || !["run", "baseline"].includes(command)) throw new Error(USAGE);
  return command === "run" ? run(values) : baseline(values);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
