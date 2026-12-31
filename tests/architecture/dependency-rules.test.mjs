import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { cruise } from "dependency-cruiser";

const require = createRequire(import.meta.url);
const { forbidden } = require("../../tools/architecture/forbidden-rules.cjs");
const { options } = require("../../.dependency-cruiser.cjs");

const cruiseOptions = {
  ruleSet: { forbidden },
  validate: true,
  tsPreCompilationDeps: true,
  enhancedResolveOptions: options.enhancedResolveOptions,
  doNotFollow: { path: "node_modules" },
  exclude: {
    path: "(^|/)(dist|dist-test|\\.next|coverage)/",
  },
  outputType: "json",
};

async function runCruise(paths) {
  const result = await cruise(paths, cruiseOptions);
  const output = typeof result.output === "string" ? JSON.parse(result.output) : result.output;
  const names = new Set();
  for (const violation of output.summary?.violations ?? []) {
    const name = violation.rule?.name ?? violation.name;
    if (name) {
      names.add(name);
    }
  }
  return { errorCount: output.summary?.error ?? 0, names, output };
}

function assertRejected(result, ruleName) {
  assert.ok(result.errorCount > 0, JSON.stringify(result.output.summary, null, 2));
  assert.ok(result.names.has(ruleName), [...result.names].join(", ") || "(no rule names)");
}

test("domain import of an infrastructure package is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/domain-imports-infrastructure"]);
  assertRejected(result, "domain-no-infrastructure");
});

test("domain import of NestJS is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/domain-imports-framework"]);
  assertRejected(result, "domain-no-frameworks");
});

test("application import of infrastructure is rejected", async () => {
  const result = await runCruise([
    "tests/architecture/fixtures/application-imports-infrastructure",
  ]);
  assertRejected(result, "application-no-outer-layers");
});

test("cross-module domain import is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/domain-cross-module"]);
  assertRejected(result, "domain-modules-do-not-import-each-other");
});

test("presentation import of infrastructure is rejected", async () => {
  const result = await runCruise([
    "tests/architecture/fixtures/presentation-imports-infrastructure",
  ]);
  assertRejected(result, "presentation-no-infrastructure");
});

test("Next.js app router import of infrastructure is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/app-router-imports-infrastructure"]);
  assertRejected(result, "presentation-no-infrastructure");
});

test("a package import of an app is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/package-imports-app"]);
  assertRejected(result, "packages-no-deployables");
});

test("a worker import of an app is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/worker-imports-app"]);
  assertRejected(result, "workers-no-apps");
});

test("a tool that imports a process, file, or network module is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/tool-imports-host-access"]);
  assertRejected(result, "tool-sdk-no-host-access");
  assertRejected(result, "tool-sdk-adapters-no-host-access");
  const rejected = (result.output.summary.violations ?? []).map((v) => v.to).sort();
  assert.deepEqual(rejected, ["child_process", "fs/promises", "net"]);
});

test("a component package that imports a host module, the registry or another one is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/component-imports-host-access"]);
  assertRejected(result, "components-no-node-builtins");
  assertRejected(result, "component-plugins-use-the-sdk-only");
  assertRejected(result, "component-registry-without-react");
  const closed = result.output.summary.violations
    .filter(({ rule }) => rule.name === "component-plugins-use-the-sdk-only")
    .map(({ to }) => to.replace(/.*packages\/components\/src\//, ""));
  assert.deepEqual(closed.sort(), ["fs/promises", "plugins/good-v1/manifest.ts", "registry.ts"]);
});

test("a circular dependency is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/circular"]);
  assertRejected(result, "no-circular");
});

test("an unresolved production import is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/unresolved-production-import"]);
  assertRejected(result, "no-unresolved");
});

test("an unresolved external framework import from domain is rejected", async () => {
  const result = await runCruise(["tests/architecture/fixtures/domain-unresolved-framework"]);
  assertRejected(result, "no-unresolved");
});

test("Next.js source may import react without an architecture violation", async () => {
  const result = await runCruise(["apps/web/src"]);
  assert.equal(
    result.errorCount,
    0,
    `${[...result.names].join(", ")}\n${JSON.stringify(result.output.summary?.violations, null, 2)}`,
  );
  const reactImports = [];
  for (const mod of result.output.modules ?? []) {
    for (const dep of mod.dependencies ?? []) {
      if (dep.module === "react" || dep.module === "next" || dep.module?.startsWith("next/")) {
        reactImports.push(dep);
      }
    }
  }
  assert.ok(reactImports.length > 0, "expected apps/web to import react or next");
  assert.ok(reactImports.every((dep) => dep.couldNotResolve !== true));
});

test("the configured report keeps and checks imports of the shared composition and its components", async () => {
  const web = "apps/web/src/presentation/editor/composition-preview.tsx";
  const worker = "workers/render-worker/src/composition/index.tsx";
  const run = async (rules) =>
    JSON.parse(
      (
        await cruise([web, worker, "packages/composition/src", "workers/agent-worker/src"], {
          ...options,
          ruleSet: { forbidden: rules },
          validate: true,
          outputType: "json",
        })
      ).output,
    );
  const report = await run(forbidden);
  const edges = (source, module) =>
    report.modules
      .find((entry) => entry.source === source)
      .dependencies.filter((edge) => edge.module === module)
      .map((edge) => edge.resolved);
  assert.ok(edges(web, "@editagent/composition").includes("packages/composition/dist/index.d.ts"));
  for (const importer of [web, worker])
    assert.ok(
      edges(importer, "@editagent/composition/react").includes(
        "packages/composition/dist/react.d.ts",
      ),
      importer,
    );
  for (const importer of [
    "packages/composition/src/application/timeline-mapping.ts",
    "workers/agent-worker/src/controlled.ts",
  ])
    assert.deepEqual(edges(importer, "@editagent/components").slice(0, 1), [
      "packages/components/dist/index.d.ts",
    ]);
  assert.equal(report.summary.error, 0);
  // The allow-lists see these edges: without their entry for the package they reject them.
  const strict = forbidden.map((rule) =>
    [
      "web-allow-list",
      "render-worker-allow-list",
      "composition-allow-list",
      "agent-worker-allow-list",
    ].includes(rule.name)
      ? {
          ...rule,
          to: {
            ...rule.to,
            pathNot: rule.to.pathNot
              .replace(rule.name === "composition-allow-list" ? "" : "packages/composition/|", "")
              .replace("packages/components/|", ""),
          },
        }
      : rule,
  );
  const names = new Set((await run(strict)).summary.violations.map(({ rule }) => rule.name));
  assert.deepEqual([...names].sort(), [
    "agent-worker-allow-list",
    "composition-allow-list",
    "render-worker-allow-list",
    "web-allow-list",
  ]);
});

test("production source satisfies the architecture rules", async () => {
  const result = await runCruise(["apps", "packages", "workers"]);
  assert.equal(
    result.errorCount,
    0,
    `${[...result.names].join(", ")}\n${JSON.stringify(result.output.summary?.violations, null, 2)}`,
  );
});
