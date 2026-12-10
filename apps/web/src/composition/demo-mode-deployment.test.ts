import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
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
  const envExamples = readdirSync(root)
    .filter((name) => /^\.env(\..+)?\.example$|^\.env\.example$/.test(name))
    .map((name) => path.join(root, name));
  const checked = [
    ...new Set([...composeFiles, ...dockerfiles, ...infra, ...workflows, ...envExamples]),
  ];
  assert.ok(checked.length > composeFiles.length);
  for (const file of checked) {
    const text = readFileSync(file, "utf8");
    assert.equal(
      text.includes(DEMO_MODE_ENV),
      false,
      `${path.relative(root, file)} must not set ${DEMO_MODE_ENV}`,
    );
  }
});
