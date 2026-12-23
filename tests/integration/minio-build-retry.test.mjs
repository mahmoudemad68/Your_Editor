import assert from "node:assert/strict";
import { test } from "node:test";
import { retryImageBuild } from "./support/retry-image-build.mjs";

function failingBuild(failures, properties = { status: 1 }) {
  const errors = [];
  return {
    errors,
    calls: 0,
    run() {
      this.calls += 1;
      if (this.calls > failures) return "built";
      const error = Object.assign(new Error(`raw build detail ${this.calls}`), properties);
      errors.push(error);
      throw error;
    },
  };
}
async function runBuild(build) {
  const lines = [];
  const result = await retryImageBuild(() => build.run(), {
    backoffMs: 1,
    log: (line) => lines.push(line),
  }).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  return { ...result, lines };
}
const retried = (attempt) => `MinIO test image build: attempt ${attempt} of 3 failed, retrying`;

test("a successful image build runs once and logs nothing", async () => {
  const build = failingBuild(0);
  assert.deepEqual(await runBuild(build), { value: "built", lines: [] });
  assert.equal(build.calls, 1);
});

test("a transient image build failure is retried and logs only the attempt counter", async () => {
  const build = failingBuild(2);
  assert.deepEqual(await runBuild(build), { value: "built", lines: [retried(1), retried(2)] });
  assert.equal(build.calls, 3);
});

test("a persistent image build failure stops after three attempts with the final error", async () => {
  const build = failingBuild(Infinity);
  const { error, lines } = await runBuild(build);
  assert.equal(build.calls, 3);
  assert.equal(error, build.errors[2]);
  assert.deepEqual(lines, [retried(1), retried(2)]);
});

test("a build timeout or missing Docker binary is not retried", async () => {
  for (const properties of [
    { status: null, code: "ETIMEDOUT" },
    { status: null, code: "ENOENT" },
  ]) {
    const build = failingBuild(Infinity, properties);
    const { error, lines } = await runBuild(build);
    assert.equal(build.calls, 1);
    assert.equal(error, build.errors[0]);
    assert.deepEqual(lines, []);
  }
});
