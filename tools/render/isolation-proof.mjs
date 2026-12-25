/** US-422: egress and process limits of the running render coordinator and executor. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { verifyEgress } from "../test/egress-proof.mjs";

const EXECUTOR_READY = `require("node:http").get(
  { socketPath: "/run/render/control.sock", path: "/ready" },
  (response) => { response.resume(); process.exit(response.statusCode === 200 ? 0 : 1); },
).on("error", () => process.exit(1));`;

const run = (args) => spawnSync("docker", args, { encoding: "utf8", timeout: 30_000 });

/** Must run before the real renders: they are the proof that the executor still works. */
export async function verifyRenderContainers({ coordinator, coordinatorImage, executor }) {
  const control = ["run", "--rm", "--network", "bridge", coordinatorImage];
  const coordinatorEgress = await verifyEgress({
    subject: ["exec", coordinator],
    control,
    required: ["postgres:5432", "redis:6379", "minio:9000"],
  });
  const executorEgress = await verifyEgress({ subject: ["exec", executor], control });

  const count = () => {
    const result = run(["exec", executor, "grep", "^max ", "/sys/fs/cgroup/pids.events"]);
    return result.status === 0 ? Number(result.stdout.trim().split(" ")[1]) : null;
  };
  const before = count();
  assert.notEqual(before, null, "The executor's process counters are unreadable");
  // The shell ends at its first refused fork; its children keep the container full for a while.
  const storm = run([
    "exec",
    executor,
    "/usr/local/bin/editagent-render-seccomp",
    "sh",
    "-c",
    "while sleep 10 >/dev/null 2>&1 & do :; done",
  ]);
  assert.notEqual(storm.status, 0, "The fork storm was never refused");
  // The executor has no room for a health check now, so the coordinator asks over the socket.
  const ready = run(["exec", coordinator, "node", "-e", EXECUTOR_READY]);
  assert.equal(ready.status, 0, "The executor must answer while its process limit is reached");
  let after = null;
  for (let i = 0; i < 60 && after === null; i++) {
    await delay(500);
    after = count();
  }
  assert.ok(after > before, "pids_limit was not reached");
  // Leave no abuse behind for the renders that follow.
  for (let i = 0; i < 60; i++) {
    const current = run(["exec", executor, "cat", "/sys/fs/cgroup/pids.current"]);
    if (current.status === 0 && Number(current.stdout) < 64)
      return { coordinatorEgress, executorEgress, refusedForks: after - before };
    await delay(500);
  }
  assert.fail("The fork storm did not end");
}
