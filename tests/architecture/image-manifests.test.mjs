/**
 * An image that installs from copied manifests needs every workspace manifest. `pnpm install`
 * tolerates a missing one, but `pnpm deploy` then fails while the image builds.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const inWorkspace = (file) =>
  ["apps", "packages", "workers"].flatMap((group) =>
    readdirSync(path.join(root, group))
      .map((name) => `${group}/${name}/${file}`)
      .filter((relative) => existsSync(path.join(root, relative))),
  );

test("every image that copies workspace manifests copies all of them", () => {
  const manifests = inWorkspace("package.json").sort();
  assert.ok(manifests.includes("packages/domain/package.json"));
  const checked = [];
  for (const dockerfile of inWorkspace("Dockerfile")) {
    const source = readFileSync(path.join(root, dockerfile), "utf8");
    const copied = [...source.matchAll(/^COPY (\S+\/package\.json) (\S+)$/gm)];
    if (copied.length === 0) continue;
    checked.push(dockerfile);
    for (const [, from, to] of copied) assert.equal(to, from, dockerfile);
    assert.deepEqual(copied.map(([, from]) => from).sort(), manifests, dockerfile);
  }
  assert.deepEqual(checked.sort(), [
    "apps/api/Dockerfile",
    "apps/web/Dockerfile",
    "workers/agent-worker/Dockerfile",
    "workers/media-worker/Dockerfile",
  ]);
});
