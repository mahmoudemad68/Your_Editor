/**
 * US-425: compares the renders of `pnpm render:test` with the reference frames in
 * tools/render/visual-baselines. Comparing never writes a reference. See
 * docs/testing/visual-regression.md.
 *
 *   node tools/render/visual-regression.mjs                    compare, exit 1 on a difference
 *   node tools/render/visual-regression.mjs --update [label…]  accept local renders
 *   … --update --from <dir> [label…]                           accept frames of the CI artifact
 */
import assert from "node:assert/strict";
import console from "node:console";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import {
  LIMITS,
  compareFrames,
  frameAt,
  joinFrames,
  probePicture,
  readFrame,
  splitFrames,
  writePng,
} from "./visual-diff.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
export const DIRECTORIES = Object.freeze({
  baselines: path.join(root, "tools/render/visual-baselines"),
  /** What tools/render/integration.mjs downloads from the real render queue. */
  renders: path.join(root, ".local/render-batch"),
  /** The CI artifact. It only ever holds frames of the cases below and the report. */
  output: path.join(root, ".local/visual-regression-public"),
});

/** `cases` maps a render to its times in microseconds, `components` a component to its renders. */
export async function loadCases(directory = DIRECTORIES.baselines) {
  const { cases, components } = JSON.parse(
    await readFile(path.join(directory, "cases.json"), "utf8"),
  );
  for (const [label, times] of Object.entries(cases)) {
    assert.match(label, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(Array.isArray(times) && times.length > 0, `${label} has no times`);
    // Canonical decimal strings of integer microseconds, as everywhere else (ADR-008).
    for (const time of times) assert.match(time, /^(0|[1-9][0-9]*)$/, label);
  }
  return { cases, components };
}

/** Labels of every timeline and fixture render that the proof stored. The FFmpeg edit tools store
 * derived media under another prefix; those are not renders of a timeline. */
export async function renderedLabels(directory) {
  const read = async (name) => {
    try {
      return JSON.parse(await readFile(path.join(directory, name), "utf8"));
    } catch (error) {
      // The proof removes report.json when it starts, so an incomplete run is never compared.
      throw new Error(`No complete render proof in ${directory}. Run pnpm render:test first.`, {
        cause: error,
      });
    }
  };
  const report = await read("report.json"),
    artifacts = [
      ...report.timeline.artifacts,
      ...report.profiles.artifacts,
      ...(await read("editing-report.json")).artifacts,
      ...(await read("audio-report.json")).artifacts,
    ];
  return [
    "fixture",
    ...artifacts.filter(({ key }) => key.startsWith("renders/")).map(({ label }) => label),
  ];
}

/** Compares a joined picture of a case with its reference, frame by frame. */
export function compareCase(expected, actual, times) {
  if (expected.width !== actual.width || expected.height !== actual.height)
    return {
      passed: false,
      reason: `picture ${actual.width}x${actual.height} instead of ${expected.width}x${expected.height}`,
    };
  const actualFrames = splitFrames(actual, times.length),
    results = splitFrames(expected, times.length).map((frame, index) => ({
      atUs: times[index],
      ...compareFrames(frame, actualFrames[index]),
    })),
    passed = results.every((result) => result.passed);
  return {
    passed,
    frames: results.map(({ picture: _picture, ...result }) => result),
    ...(passed
      ? {}
      : { picture: joinFrames(results.map((r) => r.picture ?? blank(actualFrames[0]))) }),
  };
}
const blank = ({ width, height, bytes }) => ({
  width,
  height,
  bytes: bytes.map(() => 255),
});

const readPicture = (file) => readFrame(file, probePicture(file));
function readRender(file, times) {
  const picture = probePicture(file);
  return joinFrames(times.map((time) => readFrame(file, picture, frameAt(time, picture.rate))));
}

/** Compares every case and writes the pictures of the failed ones. Returns the report. */
export async function compareAll({ baselines, renders, output }) {
  const { cases } = await loadCases(baselines),
    labels = await renderedLabels(renders),
    failures = [],
    results = {};
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  for (const label of labels)
    if (!(label in cases)) failures.push({ label, reason: "render has no case in cases.json" });
  for (const file of await readdir(baselines))
    if (file.endsWith(".png") && !(file.slice(0, -4) in cases))
      failures.push({ label: file.slice(0, -4), reason: "reference has no case in cases.json" });
  for (const [label, times] of Object.entries(cases)) {
    if (!labels.includes(label)) {
      failures.push({ label, reason: "the proof did not render this case" });
      continue;
    }
    const reference = path.join(baselines, `${label}.png`),
      known = existsSync(reference);
    let result, actual;
    try {
      actual = readRender(path.join(renders, `${label}.mp4`), times);
      result = known
        ? compareCase(readPicture(reference), actual, times)
        : { passed: false, reason: "there is no reference frame yet" };
    } catch (error) {
      result = { passed: false, reason: String(error.message).split("\n")[0].slice(0, 300) };
    }
    const { picture, ...measured } = result;
    results[label] = measured;
    if (result.passed) continue;
    failures.push({ label, reason: result.reason ?? "the picture changed" });
    const directory = path.join(output, label);
    await mkdir(directory);
    if (known) await copyFile(reference, path.join(directory, "expected.png"));
    if (actual) writePng(path.join(directory, "actual.png"), actual);
    if (picture) writePng(path.join(directory, "difference.png"), picture);
  }
  const report = { passed: failures.length === 0, limits: LIMITS, failures, results };
  await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  return report;
}

/** Rewrites the references that no longer match, or the named ones. Never runs in CI: a reference
 * changes only through a commit that somebody can review. */
export async function updateBaselines({
  baselines,
  renders,
  from,
  labels = [],
  env = process.env,
}) {
  if (env.CI || env.GITHUB_ACTIONS)
    throw new Error("Reference frames change only through a commit, never in CI.");
  const { cases } = await loadCases(baselines);
  for (const label of labels) assert.ok(label in cases, `${label} has no case in cases.json`);
  const changed = [];
  for (const [label, times] of Object.entries(cases)) {
    const reference = path.join(baselines, `${label}.png`),
      source = from ? path.join(from, label, "actual.png") : path.join(renders, `${label}.mp4`);
    if (labels.length > 0 ? !labels.includes(label) : from && !existsSync(source)) continue;
    const actual = from ? readPicture(source) : readRender(source, times);
    // Another encoder run is no reason for a binary diff that a reviewer has to look at.
    if (
      labels.length === 0 &&
      existsSync(reference) &&
      compareCase(readPicture(reference), actual, times).passed
    )
      continue;
    assert.equal(actual.width % times.length, 0, `${label} does not hold ${times.length} frames`);
    writePng(reference, actual);
    changed.push(label);
  }
  for (const file of await readdir(baselines))
    if (file.endsWith(".png") && !(file.slice(0, -4) in cases)) {
      await rm(path.join(baselines, file));
      changed.push(file.slice(0, -4));
    }
  return changed;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      update: { type: "boolean", default: false },
      from: { type: "string" },
      renders: { type: "string", default: DIRECTORIES.renders },
    },
  });
  const directories = { ...DIRECTORIES, renders: path.resolve(values.renders) };
  if (values.update) {
    if (!values.from) await renderedLabels(directories.renders);
    const changed = await updateBaselines({
      ...directories,
      from: values.from && path.resolve(values.from),
      labels: positionals,
    });
    console.log(
      changed.length > 0
        ? `Changed ${changed.length} reference frames: ${changed.join(", ")}. Look at each picture before you commit it.`
        : "Every reference frame still matches.",
    );
    return;
  }
  assert.ok(!values.from && positionals.length === 0, "--from and labels need --update");
  const { passed, failures, results } = await compareAll(directories);
  for (const { label, reason } of failures) {
    const measured = results[label]?.frames
      ?.filter((frame) => !frame.passed)
      .map(
        (f) =>
          f.reason ??
          `at ${f.atUs} us ${f.changedPixels} changed pixels (limit ${f.pixelLimit}), block shift ${f.largestBlock.toFixed(3)} (limit ${LIMITS.block})`,
      );
    console.error(`${label}: ${reason}${measured ? `: ${measured.join("; ")}` : ""}`);
  }
  if (!passed) {
    console.error(
      `Visual regression FAIL: ${failures.length} problems. Pictures: ${path.relative(root, directories.output)}. See docs/testing/visual-regression.md.`,
    );
    process.exitCode = 1;
  } else console.log(`Visual regression PASS: ${Object.keys(results).length} renders compared.`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
