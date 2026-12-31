/** US-319 T2. A tripwire for code review, not a sandbox. The reviewed tool list is what limits an
 * agent run, and it is checked at run time and in the tool-sdk unit tests. These checks read the
 * source text and make a change visible that such a list cannot see: a tool defined, registered or
 * executed in a new place, and an ambient or imported capability that is new to the SDK. They do
 * not follow values, so code that hides a name on purpose, or a change inside an already listed
 * file, can still pass. See docs/security/agent-security-model.md. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
// Installed or generated. `pnpm test` builds the web tests into `dist-test` before it runs this file.
const skipped = new Set(["node_modules", "dist", "dist-test", ".next", ".venv", "coverage"]);
function readSources(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skipped.has(entry.name) ? [] : readSources(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/.test(entry.name)
      ? [{ file: path, source: readFileSync(join(root, path), "utf8") }]
      : [];
  });
}
const production = ["apps", "packages", "workers"].flatMap(readSources);
const within = (...directories) =>
  production.filter(({ file }) => directories.some((d) => file.startsWith(`${d}/`)));
const byFile = (sources, scan) =>
  Object.fromEntries(
    sources.map((s) => [s.file, scan(s.source, s.file)]).filter(([, found]) => found.length > 0),
  );
const sorted = (found) => [...new Set(found)].sort();

/** Nodes that exist at run time. Types and type-only imports are left out. */
function runtimeNodes(ast) {
  const nodes = [];
  const visit = (node) => {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      ((ts.isImportClause(node) || ts.isImportSpecifier(node)) && node.isTypeOnly) ||
      ((ts.isExportDeclaration(node) || ts.isExportSpecifier(node)) && node.isTypeOnly) ||
      (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
    )
      return;
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return nodes;
}
const parse = (source, file = "source.ts") =>
  ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
/** Run-time nodes that spell one of the names: an identifier in any position, or a string. */
const mentions = (source, names, file) =>
  runtimeNodes(parse(source, file)).filter(
    (n) => (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && names.includes(n.text),
  );
const filesThatMention = (sources, ...names) =>
  sources.filter((s) => mentions(s.source, names, s.file).length > 0).map((s) => s.file);

/** Classes that implement a tool, under any local name of the interface. */
function toolClasses(source, file) {
  const ast = parse(source, file);
  const interfaces = /^I(?:Audio|Render|Vision|Transcription)?Tool$/;
  const aliases = new Set();
  const found = [];
  const visit = (node) => {
    if (ts.isImportSpecifier(node) && interfaces.test((node.propertyName ?? node.name).text))
      aliases.add(node.name.text);
    if (
      ts.isHeritageClause(node) &&
      ts.isClassLike(node.parent) &&
      node.types.some(({ expression: e }) => {
        const name = ts.isPropertyAccessExpression(e) ? e.name.text : e.getText(ast);
        return interfaces.test(name) || aliases.has(name);
      })
    )
      found.push(node.parent.name?.text ?? "anonymous tool class");
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return sorted(found);
}
/** Uses of a member named `register` in the usual spellings: `r.register`, `r["register"]`, and a
 * declaration or parameter that destructures it. The security model lists the forms it misses. */
function registrations(source, file) {
  const ast = parse(source, file);
  return sorted(
    runtimeNodes(ast).flatMap((node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "register")
        return [node.getText(ast)];
      if (
        ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "register"
      )
        return [node.getText(ast)];
      if (ts.isBindingElement(node)) {
        const name = node.propertyName ?? node.name;
        const key = ts.isComputedPropertyName(name) ? name.expression : name;
        if (
          ts.isStringLiteralLike(key) ? key.text === "register" : name.getText(ast) === "register"
        )
          return ["{ register }"];
      }
      return [];
    }),
  );
}
/** Global names a file uses at run time, in any position: called, aliased, passed or destructured.
 * The TypeScript binder resolves each name inside the file. A name that no import, parameter or
 * declaration of the file provides is global. `declare` only claims a global, so it stays one. */
function globals(source) {
  const file = "source.ts";
  const ast = parse(source, file);
  const program = ts.createProgram({
    rootNames: [file],
    options: { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest },
    host: {
      fileExists: (name) => name === file,
      readFile: () => undefined,
      getSourceFile: (name) => (name === file ? ast : undefined),
      getDefaultLibFileName: () => "lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    },
  });
  const checker = program.getTypeChecker();
  const isMemberName = (node, { parent } = node) =>
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ((ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) &&
      (parent.propertyName !== undefined || parent.parent.parent.moduleSpecifier !== undefined)) ||
    ts.isNamespaceExport(parent) ||
    ts.isMetaProperty(parent) ||
    ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isEnumMember(parent)) &&
      parent.name === node) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent);
  const found = [];
  for (const node of runtimeNodes(ast)) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      found.push("import()");
    if (!ts.isIdentifier(node) || isMemberName(node)) continue;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : ts.isExportSpecifier(node.parent)
        ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
    const provided = symbol?.declarations?.some(
      (d) => !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) && !d.isTypeOnly,
    );
    if (!provided) found.push(node.text);
  }
  return sorted(found);
}
/** Modules a file loads at run time. A relative path that leaves the package is shown resolved. */
function modules(source, file, inside) {
  return sorted(
    runtimeNodes(parse(source, file)).flatMap((node) => {
      let specifier;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const names = node.importClause?.namedBindings ?? node.exportClause;
        const onlyTypes =
          node.importClause?.isTypeOnly ||
          (!node.importClause?.name &&
            names?.elements?.length > 0 &&
            names.elements.every((e) => e.isTypeOnly));
        if (!onlyTypes) specifier = node.moduleSpecifier;
      } else if (ts.isExternalModuleReference(node)) specifier = node.expression;
      if (!specifier) return [];
      if (!specifier.text.startsWith(".")) return [specifier.text];
      const path = normalize(join(dirname(file), specifier.text));
      return path.startsWith(`${inside}/`) ? [] : [path];
    }),
  );
}

test("tools are defined and registered only in reviewed files", () => {
  // A new entry is a new agent capability. Review it against
  // docs/security/agent-security-model.md and REVIEWED_TOOLS before adding it here.
  assert.deepEqual(byFile(production, toolClasses), {
    "packages/tool-sdk/src/asset-search-tool.ts": ["SearchAssetsTool"],
    "packages/tool-sdk/src/audio-tools.ts": ["AudioTool"],
    "packages/tool-sdk/src/broll-tool.ts": ["BrollTool"],
    "packages/tool-sdk/src/caption-tools.ts": ["CaptionTool"],
    "packages/tool-sdk/src/component-tools.ts": [
      "AddComponentTool",
      "AddTransitionTool",
      "ListComponentsTool",
    ],
    "packages/tool-sdk/src/editing-tools.ts": ["TimelineEditingTool"],
    "packages/tool-sdk/src/font-tools.ts": ["FontRoleTool"],
    "packages/tool-sdk/src/highlight-tools.ts": ["HighlightTool"],
    "packages/tool-sdk/src/infrastructure/isolated-tool.ts": ["IsolatedTool"],
    "packages/tool-sdk/src/memory-tool.ts": ["RecordStyleTool"],
    "packages/tool-sdk/src/reframe-tool.ts": ["ReframeTool"],
    "packages/tool-sdk/src/zoom-tool.ts": ["ZoomTool"],
    "workers/render-worker/src/infrastructure/editing-media-tool.ts": ["MediaEditingTool"],
  });
  assert.deepEqual(byFile(production, registrations), {
    // Not tool registries: a NestJS module, a use case and the job event streams.
    "apps/api/src/app.module.ts": ["composition.auth.register"],
    "apps/api/src/create-api-application.ts": ["AppModule.register"],
    "apps/web/src/composition/job-proxy.ts": ["jobStreamRegistry.register"],
    // Tool registries.
    "packages/tool-sdk/src/asset-search-tool.ts": ["registry.register"],
    "packages/tool-sdk/src/audio-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/broll-tool.ts": ["registry.register"],
    "packages/tool-sdk/src/caption-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/component-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/editing-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/font-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/highlight-tools.ts": ["registry.register"],
    "packages/tool-sdk/src/memory-tool.ts": ["registry.register"],
    "packages/tool-sdk/src/reframe-tool.ts": ["registry.register"],
    "packages/tool-sdk/src/zoom-tool.ts": ["registry.register"],
    "workers/render-worker/src/infrastructure/editing-media-tool.ts": ["registry.register"],
  });
});

test("the definition scan sees a new tool class and a new registration", () => {
  for (const [source, expected] of [
    ["class ShellTool implements ITool {}", "ShellTool"],
    ["import { type ITool as T } from 'x'; class ShellTool implements T {}", "ShellTool"],
    ["class ShellTool implements sdk.IRenderTool {}", "ShellTool"],
    ["export default class implements ITool {}", "anonymous tool class"],
  ])
    assert.deepEqual(toolClasses(source), [expected], source);
  for (const [source, expected] of [
    ["new ToolRegistry().register(m, b);", "new ToolRegistry().register"],
    // The file does not name ToolRegistry, and the tool is a plain object.
    ["const add = (r: any) => r.register(m, { tool: { start } });", "r.register"],
    ["r['register'](m, b);", "r['register']"],
    ["const add = r.register;", "r.register"],
    ["const { register } = r;", "{ register }"],
    ["const { register: add } = r;", "{ register }"],
    ["const { 'register': add } = r;", "{ register }"],
    ["const { ['register']: add } = r;", "{ register }"],
    ["function f({ 'register': add }) {}", "{ register }"],
  ])
    assert.deepEqual(registrations(source), [expected], source);
});

/** Language built-ins that reach nothing outside the process, and the timers. */
const plainGlobals = new Set([
  "AbortController",
  "Array",
  "BigInt",
  "Buffer",
  "Date",
  "Error",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "clearInterval",
  "clearTimeout",
  "performance",
  "setInterval",
  "setTimeout",
  "structuredClone",
  "undefined",
]);
const unusualGlobals = (source) => globals(source).filter((name) => !plainGlobals.has(name));

test("tool-sdk production code uses no global name outside the reviewed list", () => {
  assert.deepEqual(byFile(within("packages/tool-sdk/src"), unusualGlobals), {
    "packages/tool-sdk/src/infrastructure/isolated-tool.ts": ["__dirname"],
    // The thread entry loads one absolute module path fixed at registration, never call data.
    "packages/tool-sdk/src/infrastructure/tool-thread.ts": ["import()", "process"],
  });
});

test("the global scan sees a capability in any position", () => {
  for (const [source, ...expected] of [
    ["fetch(1); new Function(''); eval(''); import('');", "Function", "eval", "fetch", "import()"],
    ["const f = fetch; f(1);", "fetch"],
    ["[1].map(fetch);", "fetch"],
    ["const net = { fetch };", "fetch"],
    ["export { fetch };", "fetch"],
    ["globalThis['fetch'](1);", "globalThis"],
    ["globalThis.globalThis.fetch(1);", "globalThis"],
    ["global.fetch(1);", "global"],
    ["const { getBuiltinModule } = process;", "process"],
    ["(process as any).getBuiltinModule('child_process');", "process"],
    ["declare const require: any; require('child_process');", "require"],
    ["class Socket extends WebSocket {}", "WebSocket"],
    ["function f(fetch: any) { fetch(1); } fetch(2);", "fetch"],
  ])
    assert.deepEqual(unusualGlobals(source), expected, source);
  // A local name, a member name and a type are not globals.
  assert.deepEqual(
    unusualGlobals(
      "import { fetch } from './x.js'; type T = typeof process; fetch(1); const o = { eval: 1 }; o.eval;",
    ),
    [],
  );
});

test("tool-sdk production code loads only reviewed modules", () => {
  const plain = new Set([
    "@editagent/domain",
    "@editagent/schemas",
    "ajv/dist/2020.js",
    "node:crypto",
  ]);
  const sdk = "packages/tool-sdk/src";
  const loaded = (source, file) => modules(source, file, sdk).filter((m) => !plain.has(m));
  // `pg` is absent: the SDK takes a Pool from its caller and can open no connection of its own.
  assert.deepEqual(byFile(within(sdk), loaded), {
    [`${sdk}/infrastructure/isolated-tool.ts`]: ["node:path", "node:worker_threads"],
    [`${sdk}/infrastructure/tool-thread.ts`]: ["node:worker_threads"],
  });
  for (const [source, ...expected] of [
    ["import { Pool } from 'pg';", "pg"],
    ["import { Pool, type PoolClient } from 'pg';", "pg"],
    ["import pg, { type Pool } from 'pg';", "pg"],
    ["import * as pg from 'pg';", "pg"],
    ["import 'pg';", "pg"],
    ["export { Pool } from 'pg';", "pg"],
    ["export * from 'pg';", "pg"],
    ["import pg = require('pg');", "pg"],
    [
      "import { x } from '../../shared/src/health-server.js';",
      "packages/shared/src/health-server.js",
    ],
    ["import type { Pool } from 'pg'; import { type PoolClient } from 'pg'; import './x.js';"],
  ])
    assert.deepEqual(loaded(source, `${sdk}/x.ts`), expected, source);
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
  assert.deepEqual(filesThatMention(production, "IsolatedTool"), [
    "packages/tool-sdk/src/index.ts",
    "packages/tool-sdk/src/infrastructure/isolated-tool.ts",
  ]);
});

test("no production file can switch off the reviewed-tool check of an executor", () => {
  // The exemption is for the proof tools of the SDK tests. `index.ts` must not export it either.
  assert.deepEqual(filesThatMention(production, "UNREVIEWED_TEST_TOOLS"), [
    "packages/tool-sdk/src/tool-surface.ts",
    "packages/tool-sdk/src/unreviewed-tools.ts",
  ]);
  const loads = (source, file) =>
    runtimeNodes(parse(source, file))
      .filter((n) => ts.isStringLiteralLike(n) && /(?:^|\/)unreviewed-tools(?:\.js)?$/.test(n.text))
      .map((n) => n.text);
  assert.deepEqual(byFile(production, loads), {
    // The registry imports only the type.
    "packages/tool-sdk/src/registry.ts": ["./unreviewed-tools.js"],
    "packages/tool-sdk/src/tool-surface.ts": ["./unreviewed-tools.js"],
  });
  assert.deepEqual(loads("export * from './unreviewed-tools.js';"), ["./unreviewed-tools.js"]);
});

test("an executor is created only in reviewed files", () => {
  // Every entry but the agent worker takes its input from an authenticated user or runs only
  // recovery. The agent worker hands its executor to the loop, which wraps it in the run guard.
  assert.deepEqual(filesThatMention(production, "ToolExecutor"), [
    "apps/api/src/infrastructure/postgres-caption-edits.ts",
    "apps/api/src/infrastructure/timeline-proposals.ts",
    "packages/tool-sdk/src/executor.ts",
    "workers/agent-worker/src/controlled.ts",
    "workers/render-worker/src/infrastructure/editing-runtime.ts",
  ]);
  for (const source of [
    "import { ToolExecutor } from 'x';",
    "import { ToolExecutor as E } from 'x';",
    "new sdk.ToolExecutor(r, a, u);",
    "new sdk['ToolExecutor'](r, a, u);",
    "const { ToolExecutor: E } = await import('x');",
  ])
    assert.equal(mentions(source, ["ToolExecutor"]).length, 1, source);
  assert.equal(mentions("import { type ToolExecutor } from 'x';", ["ToolExecutor"]).length, 0);
});

test("agent code executes a tool only through the shared primitive and the run guard", () => {
  const agent = within("packages/agent-core/src", "workers/agent-worker/src");
  assert.deepEqual(filesThatMention(agent, "executeWithIdentity", "execute"), [
    "packages/agent-core/src/runtime.ts",
  ]);
  assert.deepEqual(filesThatMention(production, "executeAgentTool"), [
    "packages/agent-core/src/loop.ts",
    "packages/agent-core/src/runtime.ts",
  ]);
  const { source } = agent.find(({ file }) => file === "packages/agent-core/src/loop.ts");
  const calls = mentions(source, ["executeAgentTool"]).filter((n) => ts.isCallExpression(n.parent));
  assert.deepEqual(
    calls.map((n) => n.parent.arguments[2]?.getText()),
    ["guard"],
  );
  // The loop touches the bare executor once, to put the guard in front of it.
  assert.deepEqual(
    mentions(source, ["executor"]).map((n) => {
      const use = n.parent.parent;
      return ts.isNewExpression(use) && use.expression.getText();
    }),
    ["RunToolGuard"],
  );
});

test("reviewed silence removal is reachable only through the authenticated API", () => {
  // US-223: a creator confirms the cuts over HTTP. The edit is not a tool, and no package or worker
  // that an agent run uses may name its use case, its rules or its table. Automatic silence removal
  // stays behind CP2 (docs/contracts/silence-review.md).
  assert.deepEqual(
    filesThatMention(
      production,
      "TimelineSilence",
      "PostgresSilenceEdits",
      "reviewSilence",
      "confirmSilence",
    ),
    [
      "apps/api/src/app.module.ts",
      "apps/api/src/application/silence-review.ts",
      "apps/api/src/application/timeline-silence.ts",
      "apps/api/src/infrastructure/postgres-silence-edits.ts",
      "apps/api/src/main.ts",
      "apps/api/src/presentation/timeline-silence.controller.ts",
    ],
  );
  assert.deepEqual(
    production
      .filter(({ source }) => /editing_silence_commands|silence-removals/.test(source))
      .map(({ file }) => file)
      .filter((file) => !file.startsWith("apps/web/")),
    [
      "apps/api/src/infrastructure/postgres-silence-edits.ts",
      // US-417: undo, redo and restore over the creator's own edit, which update its receipt.
      "apps/api/src/infrastructure/postgres-timeline-versions.ts",
      "apps/api/src/presentation/timeline-silence.controller.ts",
    ],
  );
});

test("undo, redo and restore are reachable only through the authenticated API", () => {
  // US-417: they can bring back a confirmed silence removal, so no agent run may reach them either.
  assert.deepEqual(
    filesThatMention(production, "TimelineVersions", "PostgresTimelineVersions", "restoreCommand"),
    [
      "apps/api/src/app.module.ts",
      "apps/api/src/application/timeline-versions.ts",
      "apps/api/src/infrastructure/postgres-timeline-versions.ts",
      "apps/api/src/main.ts",
      "apps/api/src/presentation/timeline-versions.controller.ts",
      "packages/domain/src/modules/editing/commands.ts",
    ],
  );
  assert.deepEqual(
    production
      .filter(({ source }) => /editing_timeline_(versions|snapshots)/.test(source))
      .map(({ file }) => file),
    ["apps/api/src/infrastructure/postgres-timeline-versions.ts"],
  );
});

/** The first argument of `fetch` and the path of each `x.json(…)` call, as written. Another use of
 * either name, such as an alias, is shown as "?". */
function requestPaths(source, file) {
  const ast = parse(source, file);
  return runtimeNodes(ast).flatMap((n) => {
    if (!ts.isIdentifier(n) && !ts.isStringLiteralLike(n)) return [];
    if (n.text !== "fetch" && n.text !== "json") return [];
    if (n.text === "json" && ts.isMethodDeclaration(n.parent)) return [];
    const callee = n.text === "json" ? n.parent : n,
      call = callee.parent;
    if (!ts.isCallExpression(call) || call.expression !== callee) return [`${n.text}: ?`];
    return [`${n.text}: ${call.arguments[n.text === "json" ? 1 : 0]?.getText(ast)}`];
  });
}

test("agent code reaches the network only through the provider and the render port", () => {
  // Any other module, `node:http` included, is a new way out for agent code. Review it before
  // adding it here. `pg` reaches PostgreSQL only.
  const plain = new Set([
    "@editagent/agent-core",
    "@editagent/analysis-core",
    // Its root entry point is data and checks. `component-registry-without-react` keeps it that way.
    "@editagent/components",
    "@editagent/domain",
    "@editagent/job-queue",
    "@editagent/schemas",
    "@editagent/shared",
    "@editagent/tool-sdk",
    "node:crypto",
    "node:fs",
    "node:path",
    "node:util",
    "pg",
  ]);
  const roots = ["packages/agent-core/src", "workers/agent-worker/src"];
  const agent = within(...roots);
  const loaded = (source, file) =>
    modules(
      source,
      file,
      roots.find((r) => file.startsWith(`${r}/`)),
    ).filter((m) => !plain.has(m));
  // The model provider. It connects to its configured origin, not to the API of the application.
  assert.deepEqual(byFile(agent, loaded), {
    "packages/agent-core/src/provider-http.ts": [
      "node:dns/promises",
      "node:http",
      "node:https",
      "node:net",
    ],
  });
  // Ways to load a module or to connect without an import declaration.
  const ambient = new Set(["import()", "global", "globalThis", "WebSocket", "EventSource"]);
  const loads = (source, file) => [
    ...globals(source).filter((name) => ambient.has(name)),
    // `require.main` only tells whether the file is the entry point.
    ...mentions(source, ["require"], file)
      .filter((n) => n.parent.getText() !== "require.main")
      .map(() => "require"),
  ];
  assert.deepEqual(byFile(agent, loads), {});
  assert.deepEqual(filesThatMention(agent, "getBuiltinModule", "createRequire"), []);
  const inAgent = `${roots[0]}/x.ts`;
  for (const [source, expected] of [
    ["import { request } from 'node:http';", "node:http"],
    ["import http from 'http';", "http"],
    ["import * as net from 'node:net';", "node:net"],
    ["import { fetch as get } from 'undici';", "undici"],
    ["export { request } from 'node:https';", "node:https"],
  ])
    assert.deepEqual(loaded(source, inAgent), [expected], source);
  for (const [source, expected] of [
    ["const { request } = await import('node:http');", "import()"],
    ["globalThis['fe' + 'tch'](1);", "globalThis"],
    ["if (require.main === module) require('node:http');", "require"],
  ])
    assert.deepEqual(loads(source), [expected], source);

  // The one agent-side client of the API carries the actor's session, so its paths are pinned.
  const port = "workers/agent-worker/src/render-port.ts";
  assert.deepEqual(filesThatMention(agent, "fetch"), [port]);
  assert.deepEqual(requestPaths(agent.find(({ file }) => file === port).source, port), [
    "fetch: this.origin + path",
    "json: `/projects/${input.projectId}/timelines/${input.timeline.id}/render`",
    "json: `/projects/${project}/exports/${id}`",
    "json: `/projects/${project}/exports/${id}/validation`",
  ]);
  // A quoted, joined or stored path and an alias all change that list.
  for (const [source, ...expected] of [
    ["this.json(a, '/projects/' + p + '/x', s);", "json: '/projects/' + p + '/x'"],
    ["this.json(a, ['', 'projects', p].join('/'), s);", "json: ['', 'projects', p].join('/')"],
    ["const u = '/x'; this.json(a, u, s);", "json: u"],
    ["this['json'](a, '/x', s);", "json: '/x'"],
    ["const send = this.json; send(a, '/x', s);", "json: ?"],
    ["const send = fetch; send('/x');", "fetch: ?"],
  ])
    assert.deepEqual(requestPaths(source), expected, source);
});
