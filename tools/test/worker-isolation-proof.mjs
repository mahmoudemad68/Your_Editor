/**
 * US-422 proof against the disposable Compose stack: the media worker's effective container
 * settings, its network and its behaviour under resource abuse. The render containers have the
 * same proof in tools/render/isolation-proof.mjs. compose.yaml itself is guarded by
 * tests/architecture/worker-isolation.test.mjs.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import path from "node:path";
import { BOMB } from "./media-bomb.mjs";
import { verifyEgress } from "./egress-proof.mjs";

const WORK = "/media-scratch/us422-abuse";
const RESULT = "US422_ABUSE ";

function probe(args, input, options) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      ...options,
      timeout: 140_000,
      stdio: ["pipe", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve(output) : reject(new Error(`The abuse probe exited ${code}`)),
    );
    child.stdin.end(input);
  });
}

/** `fixtures` is the directory that createMediaBomb filled. */
export async function verifyWorkerIsolation(root, env, fixtures) {
  const options = { cwd: root, env };
  const docker = (args, input) => {
    const result = spawnSync("docker", args, {
      ...options,
      input,
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(result.status, 0, `docker ${args[0]} failed: ${result.stderr}`);
    return result.stdout;
  };
  const inspect = (service) => {
    const id = docker(["compose", "ps", "-q", service]).trim();
    return JSON.parse(docker(["inspect", id]))[0];
  };
  const worker = inspect("media-worker");
  const host = worker.HostConfig;
  assert.equal(worker.Config.User, "10001:10001");
  assert.equal(host.ReadonlyRootfs, true);
  assert.equal(host.Privileged, false);
  assert.deepEqual(host.CapDrop, ["ALL"]);
  // No seccomp entry means the runtime's default profile applies.
  assert.deepEqual(host.SecurityOpt, ["no-new-privileges:true"]);
  assert.equal(host.NanoCpus, 2e9);
  assert.equal(host.Memory, 4 * 1024 ** 3);
  assert.equal(host.MemorySwap, host.Memory);
  assert.equal(host.PidsLimit, 256);

  const networks = Object.keys(worker.NetworkSettings.Networks);
  assert.equal(networks.length, 1);
  const [network] = JSON.parse(docker(["network", "inspect", networks[0]]));
  assert.equal(network.Internal, true);
  const gateway = network.IPAM.Config[0]?.Gateway;
  const [api] = Object.values(inspect("api").NetworkSettings.Networks);
  const attempted = await verifyEgress({
    subject: ["compose", "exec", "-T", "media-worker"],
    control: ["compose", "exec", "-T", "api"],
    required: ["postgres:5432", "redis:6379", "seaweed-s3:8333"],
    forbidden: [`${api.IPAddress}:3001`],
    // An internal bridge still has a host address: ports published on all host addresses may
    // answer there. Recorded as a known limit, see docs/security/worker-isolation.md.
    observed: gateway ? [`${gateway}:3001`] : [],
    options,
  });

  const exec = ["compose", "exec", "-T", "media-worker"];
  const rootWrite = spawnSync("docker", [...exec, "touch", "/app/us422"], options);
  assert.notEqual(rootWrite.status, 0, "The root filesystem must be read-only");
  docker([...exec, "mkdir", WORK]);
  for (const name of ["bomb.mp4", "normal.mp4"])
    docker(
      [...exec, "sh", "-c", 'cat > "$0"', `${WORK}/${name}`],
      readFileSync(path.join(fixtures, name)),
    );
  const output = await probe(
    [
      ...exec,
      "node",
      "-",
      "/app/dist",
      WORK,
      String(BOMB.durationUs),
      String(BOMB.normalDurationUs),
    ],
    readFileSync(path.join(root, "tools/test/worker-abuse-probe.cjs")),
    options,
  );
  const line = output.split("\n").find((text) => text.startsWith(RESULT));
  assert.ok(line, "The abuse probe reported no result");
  docker([...exec, "rm", "-r", WORK]);

  // The container that ran the abuse is still the one that was started.
  const after = inspect("media-worker");
  assert.equal(after.State.Running, true);
  assert.equal(after.State.StartedAt, worker.State.StartedAt);
  const evidence = { egress: attempted, abuse: JSON.parse(line.slice(RESULT.length)) };
  console.log("US422_WORKER_ISOLATION", JSON.stringify(evidence));
  return evidence;
}
