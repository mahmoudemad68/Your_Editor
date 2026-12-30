/** The smoke script against a server on the loopback interface. No provider is called. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import {
  COST_CAP_MICROS,
  smoke,
  smokeModel,
  smokeSettings,
} from "../../tools/agent/claude-smoke.mjs";

const { URL } = globalThis;
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "packages/agent-core/package.json"));
const { createControlledReplayPermit, offlinePlanner } = require("./dist/index.js");
const key = randomBytes(24).toString("hex");
const reading = {
  intent: "remove",
  reference: { kind: "topic", phrase: "coffee machine", which: "only" },
};

test("the smoke test makes exactly one small request and returns the model, the reason, the usage and the price", async (t) => {
  const requests = [];
  let answer;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const { status = 200, value = reading, ...change } = answer;
      response.writeHead(status, { "content-type": "application/json", "retry-after": "0" });
      response.end(
        JSON.stringify({
          id: "msg_loopback",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-5",
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify(value) }],
          usage: { input_tokens: 900, output_tokens: 40 },
          ...change,
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const permit = createControlledReplayPermit({
    nodeEnvironment: "test",
    runtime: "development",
    qualification: "isolated-v1",
  });
  // Every case of this test counts its requests: one, whatever the answer is.
  const run = async (next) => {
    answer = next;
    requests.length = 0;
    const result = await smoke(
      smokeModel(offlinePlanner(smokeSettings(), permit), () => key, {
        endpoint,
        allowedOrigins: [new URL(endpoint).origin],
        allowedAddresses: ["127.0.0.1"],
      }),
    );
    assert.equal(requests.length, 1, JSON.stringify(next));
    return result;
  };
  const usage = {
    inputTokens: 900,
    outputTokens: 40,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
  };
  const measured = { usage, costUsd: 0.0022 };
  assert.deepEqual(await run({}), {
    ok: true,
    model: "claude-sonnet-5-5",
    stopReason: "end_turn",
    ...measured,
  });
  assert.equal(requests[0].max_tokens, 256);

  const failed = { ok: false, model: "claude-sonnet-5-5" };
  assert.deepEqual(await run({ value: { intent: "remove" } }), {
    ...failed,
    stopReason: "end_turn",
    ...measured,
  });
  assert.deepEqual(await run({ stop_reason: "max_tokens" }), {
    ...failed,
    stopReason: "max_tokens",
    failure: "truncated",
    ...measured,
  });
  assert.deepEqual(await run({ status: 401 }), {
    ...failed,
    stopReason: null,
    failure: "authentication",
  });
  // A run of the planner sends these again. The answer allows that at once.
  for (const [status, failure] of [
    [429, "rate_limited"],
    [503, "unavailable"],
  ])
    assert.deepEqual(await run({ status }), { ...failed, stopReason: null, failure });

  // The usage of the answer counts, not what the request was estimated to cost.
  const reported = (input_tokens) => run({ usage: { input_tokens, output_tokens: 40 } });
  const above = await reported(30_000);
  assert.deepEqual([above.ok, above.failure, above.costUsd], [false, "cost_above_cap", 0.0604]);
  const atCap = await reported(24_800);
  assert.deepEqual([atCap.ok, atCap.failure, atCap.costUsd], [true, undefined, 0.05]);
  const unknown = await run({ usage: undefined });
  assert.deepEqual([unknown.ok, unknown.costUsd], [true, null]);
  assert.equal(COST_CAP_MICROS, 50_000);
  assert.equal(smokeSettings().maxCostMicrosPerRun, COST_CAP_MICROS);
});

test("the smoke script needs the path of a private key file, and never prints it or the key", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "claude-smoke-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = path.join(directory, "open");
  writeFileSync(open, key, { mode: 0o644 });
  for (const [args, message] of [
    [[], /Usage/],
    [["--key-file", "relative"], /Usage/],
    [["--key-file", path.join(directory, "missing")], /cannot be opened/],
    [["--key-file", open], /open to every user/],
    // The key itself in the wrong place.
    [[key], /claude_smoke_failed/],
    [["--key-file", key], /Usage/],
  ]) {
    const result = spawnSync(process.execPath, ["tools/agent/claude-smoke.mjs", ...args], {
      cwd: root,
      env: { PATH: process.env.PATH },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
    for (const secret of [key, directory]) assert.equal(result.stderr.includes(secret), false);
  }
});
