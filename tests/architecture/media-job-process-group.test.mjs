/**
 * US-422 (QA-212-1): the media worker's job supervisor measures and kills one process group, so
 * every FFmpeg of a job must stay in that group. This reads the source text and does not follow
 * values. An import from media-core that is not listed here fails, so that a new way to run FFmpeg
 * is reviewed. job-resources.test.ts proves the behaviour. See docs/security/worker-isolation.md.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
const MEDIA_CORE = "@editagent/media-core";
/** These run FFmpeg. The value is the index of the process-group argument. */
const RUNNERS = new Map([
  ["FFmpegAudioAnalyzer", 2],
  ["ffmpegVersion", 2],
]);
/** FfmpegExecutor gets the group in each execute() call. The others do not run FFmpeg;
 * FFprobeMediaProbe starts FFprobe in the caller's group. */
const REVIEWED = new Set([
  "FfmpegExecutor",
  "FFprobeMediaProbe",
  "FFPROBE_SHOW_ENTRIES",
  "FfmpegError",
  "ASSET_FRAME_BYTES",
  "MAX_PACKET_LIST_BYTES",
  "DEFAULT_AUDIO_ANALYSIS_CONFIG",
  "buildDerivativePreset",
  "buildSandboxDecodeArgs",
  "buildSandboxFirstFrameArgs",
  "buildSandboxFrameArgs",
  "buildSandboxPacketTimesArgs",
  "mapFfprobeDocument",
  "mediaCorePackageName",
  "readPictureTiming",
]);
/** The worker process itself asks for the version here, outside any job, so no job group exists. */
const OUTSIDE_JOBS = { "workers/media-worker/src/consume-analysis.ts": "ffmpegVersion" };
/** Creates the job's group. */
const SUPERVISOR = "workers/media-worker/src/infrastructure/child-job-supervisor.ts";

const isSupervised = (node) =>
  node !== undefined && ts.isStringLiteral(node) && node.text === "supervised";
function hasSupervisedOption(node) {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return false;
  const at = node.properties.findLastIndex((p) => p.name?.getText() === "processGroup");
  return (
    at >= 0 &&
    isSupervised(node.properties[at].initializer) &&
    // A later spread could replace the value.
    !node.properties.slice(at).some(ts.isSpreadAssignment)
  );
}

function violations(source, file = "workers/media-worker/src/handlers/new.ts") {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text === MEDIA_CORE) {
      if (node.importClause?.isTypeOnly) return;
      const bindings = node.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) found.push("unnamed import");
      else
        for (const item of bindings.elements) {
          const name = (item.propertyName ?? item.name).text;
          if (item.isTypeOnly) continue;
          if (item.propertyName) found.push(`renamed import of ${name}`);
          else if (!RUNNERS.has(name) && !REVIEWED.has(name)) found.push(`unreviewed ${name}`);
        }
      return;
    }
    // require(), import() and re-exports would hide the names from the check above.
    if (ts.isStringLiteralLike(node) && node.text === MEDIA_CORE) found.push("indirect import");
    if (ts.isIdentifier(node) && RUNNERS.has(node.text)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node;
      const isCall =
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node;
      if (
        !isPropertyName &&
        OUTSIDE_JOBS[file] !== node.text &&
        !(isCall && isSupervised(parent.arguments?.[RUNNERS.get(node.text)]))
      )
        found.push(node.text);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "execute") {
      const call = node.parent;
      if (
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        !hasSupervisedOption(call.arguments[1])
      )
        found.push("execute");
    }
    if (ts.isPropertyAssignment(node) && node.name.getText() === "detached" && file !== SUPERVISOR)
      found.push("detached");
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return found;
}

test("US-422 every FFmpeg of a media job stays in the job's process group", () => {
  const directory = "workers/media-worker/src";
  const files = readdirSync(join(root, directory), { recursive: true })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => join(directory, name));
  assert.ok(files.includes(SUPERVISOR));
  assert.deepEqual(
    files.flatMap((file) =>
      violations(readFileSync(join(root, file), "utf8"), file).map((found) => `${file}: ${found}`),
    ),
    [],
  );
});

test("US-422 the process-group check rejects each way to leave the group", () => {
  for (const source of [
    "new FFmpegAudioAnalyzer(config, path).analyze(input);",
    'new FFmpegAudioAnalyzer(config, path, "owned").analyze(input);',
    "class Other extends FFmpegAudioAnalyzer {}",
    "ffmpegVersion(path, signal);",
    "probe(ffmpegVersion);",
    "executor.execute(args, { signal, timeoutMs });",
    'executor.execute(args, { processGroup: "owned", signal });',
    'executor.execute(args, { processGroup: "supervised", ...options });',
    "executor.execute(args, options);",
    "const run = executor.execute;",
    'spawn("sh", [], { detached: true });',
    'import { mixAudio } from "@editagent/media-core";',
    'import { FfmpegExecutor as Runner } from "@editagent/media-core";',
    'import * as media from "@editagent/media-core";',
    'const media = require("@editagent/media-core");',
    'export { ffmpegVersion as version } from "@editagent/media-core";',
  ])
    assert.notDeepEqual(violations(source), [], source);
  for (const source of [
    'new FFmpegAudioAnalyzer(config, path, "supervised").analyze(input);',
    'ffmpegVersion(path, signal, "supervised");',
    'executor.execute(args, { ...options, processGroup: "supervised" });',
    'import { type FfmpegProgress, FfmpegExecutor } from "@editagent/media-core";',
  ])
    assert.deepEqual(violations(source), [], source);
});
