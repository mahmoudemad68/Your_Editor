import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { DEMO_MODE_ENV } from "./workspace-mode";

/** Repository root: the nearest ancestor with pnpm-workspace.yaml. */
function repositoryRoot(): string {
  let directory = __dirname;
  while (!existsSync(path.join(directory, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(directory);
    assert.notEqual(parent, directory, "repository root not found");
    directory = parent;
  }
  return directory;
}

const SKIP = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "dist-test",
  ".turbo",
  ".venv",
  "coverage",
  "graphify-out",
  ".local",
]);

function walk(directory: string, accept: (file: string) => boolean): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const file = path.join(directory, name);
    if (statSync(file).isDirectory()) return walk(file, accept);
    return accept(file) ? [file] : [];
  });
}

/** The browser-exposed variant would inline the flag into client bundles; it must not exist. */
const PUBLIC_DEMO_MODE_ENV = `NEXT_PUBLIC_${DEMO_MODE_ENV}`;

function assertFlagAbsent(root: string, file: string, text: string, where: string): void {
  for (const name of [PUBLIC_DEMO_MODE_ENV, DEMO_MODE_ENV]) {
    assert.equal(
      text.includes(name),
      false,
      `${path.relative(root, file)} (${where}) must not set ${name}`,
    );
  }
}

test("no compose file, Dockerfile, infra or workflow configuration sets the demo flag", () => {
  const root = repositoryRoot();
  const composeFiles = ["compose.yaml", "compose.staging.yaml"].map((name) =>
    path.join(root, name),
  );
  for (const file of composeFiles) assert.ok(existsSync(file), `${file} exists`);
  const dockerfiles = ["apps", "workers", "infra", "packages"].flatMap((top) =>
    walk(path.join(root, top), (file) =>
      /(^|\.)Dockerfile(\.|$)|^Dockerfile/.test(path.basename(file)),
    ),
  );
  assert.ok(
    dockerfiles.some((file) => file.endsWith(path.join("apps", "web", "Dockerfile"))),
    "the web Dockerfile is checked",
  );
  const infra = walk(path.join(root, "infra"), () => true);
  const workflows = walk(path.join(root, ".github"), (file) => /\.ya?ml$/.test(file));
  const checked = [...new Set([...composeFiles, ...dockerfiles, ...infra, ...workflows])];
  assert.ok(checked.length > composeFiles.length);
  for (const file of checked) assertFlagAbsent(root, file, readFileSync(file, "utf8"), "file");
});

/** Keep Next's client environment mapping statically inspectable. */
function assertStaticNextEnvironment(file: string, text: string): void {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node): void {
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (
          !property.name ||
          !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
          property.name.text !== "env"
        )
          continue;
        assert.ok(
          ts.isPropertyAssignment(property) && ts.isObjectLiteralExpression(property.initializer),
          `${file} env must be a statically named object`,
        );
        for (const binding of property.initializer.properties) {
          assert.ok(
            ts.isPropertyAssignment(binding) &&
              (ts.isIdentifier(binding.name) || ts.isStringLiteral(binding.name)),
            `${file} env must explicitly name each binding`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

test("Next environment scan rejects env spreads, references and computed binding names", () => {
  const file = "next.config.ts";
  for (const source of [
    "export default { env: { ...process.env } }",
    "const inject = process.env; export default { env: inject }",
    "const env = process.env; export default { env }",
    "export default { env: { [someName]: true } }",
  ])
    assert.throws(() => assertStaticNextEnvironment(file, source), /env must/);
  assert.doesNotThrow(() =>
    assertStaticNextEnvironment(file, "export default { env: { buildId: 'x' } }"),
  );
});

test("no Next.js config, turbo.json or .env example sets the demo flag", () => {
  const root = repositoryRoot();
  const nextConfigs = ["apps", "packages"].flatMap((top) =>
    walk(path.join(root, top), (file) => /^next\.config\.[cm]?[jt]s$/.test(path.basename(file))),
  );
  assert.ok(
    nextConfigs.some((file) => file.startsWith(path.join(root, "apps", "web") + path.sep)),
    "the web next.config is checked",
  );
  for (const file of nextConfigs) {
    assertStaticNextEnvironment(path.relative(root, file), readFileSync(file, "utf8"));
  }
  const turbo = path.join(root, "turbo.json");
  assert.ok(existsSync(turbo), "turbo.json exists");
  const envExamples = walk(root, (file) => /^\.env(\..+)?\.example$/.test(path.basename(file)));
  assert.ok(
    envExamples.includes(path.join(root, ".env.example")),
    "the root .env.example is checked",
  );
  const deployEnv = walk(root, (file) =>
    /^\.env(?:\.production(?:\.local)?)?$/.test(path.basename(file)),
  );
  for (const file of [...nextConfigs, turbo, ...envExamples, ...deployEnv]) {
    assertFlagAbsent(root, file, readFileSync(file, "utf8"), "file");
  }
});

test("no package.json field or script sets the demo flag", () => {
  const root = repositoryRoot();
  const manifests = [
    path.join(root, "package.json"),
    ...["apps", "packages", "workers", "tools"].flatMap((top) =>
      walk(path.join(root, top), (file) => path.basename(file) === "package.json"),
    ),
  ];
  assert.ok(
    manifests.includes(path.join(root, "apps", "web", "package.json")),
    "the web package.json is checked",
  );
  for (const file of manifests) {
    const contents = readFileSync(file, "utf8");
    const manifest = JSON.parse(contents) as { scripts?: Record<string, string> };
    for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
      assertFlagAbsent(root, file, command, `script "${name}"`);
    }
    assertFlagAbsent(root, file, contents, "manifest");
  }
});
