/**
 * The minimal OpenCV recipe stays pinned, and its workflow stays an unprivileged,
 * path-filtered check that publishes nothing.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const read = (relativePath) => readFileSync(path.join(root, relativePath), "utf8");
const recipe = (name) => read(`tools/opencv-minimal/${name}`);

test("the workflow has read access only, no secrets and no publication", () => {
  const workflow = read(".github/workflows/opencv-minimal.yml");
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.equal(workflow.includes(": write"), false);
  assert.doesNotMatch(workflow, /secrets\.|vars\.|docker push|docker login|gh release|attest/);
  assert.doesNotMatch(workflow, /pull_request_target|workflow_run|environment:/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /timeout-minutes: \d+/);
  const uses = [...workflow.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
  assert.equal(uses.length, 3);
  for (const action of uses) {
    assert.match(action, /^actions\/[\w-]+@[0-9a-f]{40}$/);
  }
});

test("the workflow runs only when the recipe or the workflow changes", () => {
  const workflow = read(".github/workflows/opencv-minimal.yml");
  const paths = [...workflow.matchAll(/paths:\n((?: {6}- .+\n)+)/g)].map((match) =>
    match[1].trim().split(/\n\s*/),
  );
  const expected = ["- tools/opencv-minimal/**", "- .github/workflows/opencv-minimal.yml"];
  assert.deepEqual(paths, [expected, expected]);
});

test("no expression reaches a workflow script", () => {
  const workflow = read(".github/workflows/opencv-minimal.yml");
  const expressions = workflow.split("\n").filter((line) => line.includes("${{"));
  for (const line of expressions) {
    assert.match(line, /^\s*(group|cancel-in-progress|ref|if): /);
  }
});

test("builder images, sources and packages are pinned", () => {
  const dockerfile = recipe("Dockerfile");
  const stages = new Set(["scratch"]);
  for (const [, image, stage] of dockerfile.matchAll(/^FROM (\S+) AS (\S+)$/gm)) {
    assert.equal(stages.has(image) || /@sha256:[0-9a-f]{64}$/.test(image), true, image);
    stages.add(stage);
  }
  assert.equal(/^# syntax=/m.test(dockerfile), false);
  assert.match(dockerfile, /snapshot\.debian\.org\/archive\/\$1\/\d{8}T\d{6}Z/);
  assert.match(dockerfile, /^RUN --network=none python build\.py /m);
  assert.match(JSON.parse(recipe("recipe.json")).sdist.sha256, /^[0-9a-f]{64}$/);
  for (const name of ["build-requirements.txt", "qualify-requirements.txt"]) {
    const requirements = recipe(name)
      .replace(/\\\n/g, " ")
      .split("\n")
      .filter((line) => /^\w/.test(line));
    assert.equal(requirements.length > 0, true);
    for (const line of requirements) {
      assert.match(line, /^[\w.-]+==\S+ .*--hash=sha256:[0-9a-f]{64}/);
    }
  }
});

test("the builder uses the same distribution as the AI worker image", () => {
  const tag = (text) => text.match(/^FROM (python:[^@\s]+)@sha256/m)[1];
  assert.equal(tag(recipe("Dockerfile")), tag(read("workers/ai-worker/Dockerfile")));
});

test("the flags that keep the rejected libraries out are set", () => {
  const flags = new Set(recipe("cmake-args.txt").trim().split(/\s+/));
  for (const flag of [
    "-DWITH_FFMPEG=OFF",
    "-DWITH_IPP=OFF",
    "-DBUILD_ZLIB=OFF",
    "-DCMAKE_SKIP_RPATH=ON",
    "-DVIDEOIO_ENABLE_PLUGINS=OFF",
  ]) {
    assert.equal(flags.has(flag), true, flag);
  }
});
