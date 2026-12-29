/** US-422: which TCP destinations a container can open. Shared by the Compose and render proofs. */
import assert from "node:assert/strict";
import { lookup } from "node:dns/promises";
import { spawnSync } from "node:child_process";

// Runs in the container under test. Any connection counts, whatever is behind it.
const CONNECT = `
const net = require("node:net");
Promise.all(process.argv.slice(1).map((target) => new Promise((done) => {
  const at = target.lastIndexOf(":");
  const socket = net.connect(Number(target.slice(at + 1)), target.slice(0, at));
  const finish = (result) => { socket.destroy(); done([target, result]); };
  socket.setTimeout(5000, () => finish("timeout"));
  socket.once("connect", () => finish("connected"));
  socket.once("error", (error) => finish(error.code ?? "error"));
}))).then((results) => console.log(JSON.stringify(Object.fromEntries(results))));`;

function connect(docker, targets, options) {
  const result = spawnSync("docker", [...docker, "node", "-e", CONNECT, ...targets], {
    encoding: "utf8",
    timeout: 60_000,
    ...options,
  });
  assert.equal(result.status, 0, "The connection probe did not run: " + result.stderr);
  return JSON.parse(result.stdout);
}

/**
 * `subject` and `control` are docker arguments that start a command in a container. The control
 * has ordinary networking and must reach every forbidden target, so a refusal in the subject
 * comes from its network and not from an offline runner. `observed` targets are only recorded.
 */
export async function verifyEgress({
  subject,
  control,
  required = [],
  forbidden = [],
  observed = [],
  options = {},
}) {
  const { address } = await lookup("github.com", { family: 4 });
  const targets = [`${address}:443`, "github.com:443", ...forbidden];
  const reachable = connect(control, targets, options);
  for (const target of targets)
    assert.equal(reachable[target], "connected", `The control cannot reach ${target}`);
  const attempted = connect(subject, [...targets, ...required, ...observed], options);
  for (const target of targets)
    assert.notEqual(attempted[target], "connected", `Outbound connection to ${target} succeeded`);
  for (const target of required)
    assert.equal(attempted[target], "connected", `${target} must stay reachable`);
  return attempted;
}
