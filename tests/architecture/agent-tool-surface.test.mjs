/** US-319 T2. The reviewed tool list is checked at run time and in the tool-sdk unit tests. These
 * checks cover what a list cannot see: a tool defined or registered somewhere else, ambient
 * capabilities that need no import, and an agent path that skips the run guard. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
const skipped = new Set(["node_modules", "dist", ".next", ".venv", "coverage"]);
function productionSources(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skipped.has(entry.name) ? [] : productionSources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|\.d\.ts$/.test(entry.name)
      ? [{ file: path, source: readFileSync(join(root, path), "utf8") }]
      : [];
  });
}
function identifiers(source, visitor) {
  const ast = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    visitor(node, ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
}
/** Classes that implement a tool, and calls that register one on a ToolRegistry. */
function toolDefinitions({ source }) {
  const found = new Set();
  const usesRegistry = /\bToolRegistry\b/.test(source);
  identifiers(source, (node, ast) => {
    if (
      ts.isHeritageClause(node) &&
      ts.isClassLike(node.parent) &&
      node.types.some((t) =>
        /^I(?:Audio|Render|Vision|Transcription)?Tool$/.test(t.expression.getText(ast)),
      )
    )
      found.add(node.parent.name?.text ?? "anonymous tool class");
    if (
      usesRegistry &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "register"
    )
      found.add("register");
  });
  return [...found].sort();
}
const ambient = new Set([
  "fetch",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "eval",
  "Function",
  "require",
]);
function ambientCapabilities(source) {
  const found = new Set();
  identifiers(source, (node) => {
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.expression) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) found.add("import()");
      if (ts.isIdentifier(node.expression) && ambient.has(node.expression.text))
        found.add(node.expression.text);
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        ["globalThis", "global", "process"].includes(node.expression.expression.text)
      )
        found.add(`${node.expression.expression.text}.${node.expression.name.text}`);
    }
  });
  return [...found].sort();
}

test("tools are defined and registered only in reviewed files", () => {
  const actual = Object.fromEntries(
    ["apps", "packages", "workers"]
      .flatMap(productionSources)
      .map((s) => [s.file, toolDefinitions(s)])
      .filter(([, found]) => found.length > 0),
  );
  // A new entry is a new agent capability. Review it against
  // docs/security/agent-security-model.md and REVIEWED_TOOLS before adding it here.
  assert.deepEqual(actual, {
    "packages/tool-sdk/src/caption-tools.ts": ["CaptionTool", "register"],
    "packages/tool-sdk/src/editing-tools.ts": ["TimelineEditingTool", "register"],
    "packages/tool-sdk/src/infrastructure/isolated-tool.ts": ["IsolatedTool"],
    "workers/render-worker/src/infrastructure/editing-media-tool.ts": [
      "MediaEditingTool",
      "register",
    ],
  });
});

test("the definition scan sees a new tool class and a new registration", () => {
  assert.deepEqual(toolDefinitions({ source: "class ShellTool implements ITool {}" }), [
    "ShellTool",
  ]);
  assert.deepEqual(
    toolDefinitions({
      source: "const r = new ToolRegistry(); r.register(manifest, { mode: 'in-process', tool });",
    }),
    ["register"],
  );
});

test("tool-sdk production code has no ambient network or code-evaluation capability", () => {
  const actual = Object.fromEntries(
    productionSources("packages/tool-sdk/src")
      .map((s) => [s.file, ambientCapabilities(s.source)])
      .filter(([, found]) => found.length > 0),
  );
  // The thread entry loads one absolute module path fixed at registration, never call data.
  assert.deepEqual(actual, {
    "packages/tool-sdk/src/infrastructure/tool-thread.ts": ["import()", "process.exit"],
  });
  assert.deepEqual(
    ambientCapabilities("fetch(u); new Function(c); eval(c); globalThis.fetch(u); import(p);"),
    ["Function", "eval", "fetch", "globalThis.fetch", "import()"],
  );
});

test("a new tool-sdk runtime dependency needs review", () => {
  const { dependencies } = JSON.parse(
    readFileSync(join(root, "packages/tool-sdk/package.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(dependencies).sort(), [
    "@editagent/domain",
    "@editagent/schemas",
    "ajv",
    "pg",
  ]);
});

test("no production composition uses the generic isolated-module tool", () => {
  for (const { file, source } of ["apps", "packages", "workers"].flatMap(productionSources))
    assert.ok(!/new\s+IsolatedTool\b/.test(source), file);
});

test("the agent loop reaches the executor only through the run guard", () => {
  const callers = ["apps", "packages", "workers"]
    .flatMap(productionSources)
    .filter(({ source }) => /\bexecuteAgentTool\s*\(/.test(source))
    .map(({ file }) => file)
    .sort();
  assert.deepEqual(callers, [
    "packages/agent-core/src/loop.ts",
    "packages/agent-core/src/runtime.ts",
  ]);
  const loop = readFileSync(join(root, "packages/agent-core/src/loop.ts"), "utf8");
  const uses = [];
  identifiers(loop, (node, ast) => {
    if (ts.isPropertyAccessExpression(node) && node.getText(ast) === "deps.executor")
      uses.push(ts.isNewExpression(node.parent) && node.parent.expression.getText(ast));
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "executeAgentTool")
      assert.equal(node.arguments[2]?.getText(ast), "guard");
  });
  assert.deepEqual(uses, ["RunToolGuard"]);
});
