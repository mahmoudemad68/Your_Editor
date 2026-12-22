/** Issue #50 container proofs for the executor's syscall profile. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const LAUNCHER = "/usr/local/bin/editagent-render-seccomp";
const ASSERT_ISOLATION =
  "try{require('./dist/infrastructure/security.js').assertRenderIsolation()}catch(e){console.error(e.message);process.exit(1)}";
export const DENIED = [
  "attachSibling",
  "process_vm_readv",
  "process_vm_writev",
  "pidfd_getfd",
  "memfd_create",
  "memfd_create_noexec",
];

function run(args, input) {
  const result = spawnSync("docker", args, { encoding: "utf8", input, timeout: 60000 });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export async function verifySeccompProfile({ executor, executorFlags, image }) {
  const source = await readFile(new URL("./seccomp-probe.pl", import.meta.url), "utf8");
  const probe = (...launcher) => {
    const result = run(["exec", "-i", executor, ...launcher, "perl", "-"], source);
    assert.equal(result.status, 0, "Syscall probe failed: " + result.stderr);
    return JSON.parse(result.stdout);
  };
  // `docker exec` starts outside the entrypoint, so it has the runtime profile
  // alone. Without this control a denial could come from Yama or the runtime.
  const runtimeOnly = probe(),
    profiled = probe(LAUNCHER);
  for (const result of [runtimeOnly, profiled]) {
    assert.equal(result.uid, "10001");
    assert.equal(result.noNewPrivs, "1");
  }
  for (const call of ["attachSibling", "memfd_create"])
    assert.equal(
      runtimeOnly[call],
      "ok",
      call + " is no longer allowed by the runtime profile, so this probe proves nothing",
    );
  for (const call of DENIED)
    assert.equal(profiled[call], "EPERM", call + " must be denied by the executor profile");
  const executorFilters = Number(runtimeOnly.seccompFilters) + 1;
  assert.equal(Number(profiled.seccompFilters), executorFilters);

  // The long-running executor itself, not only processes this test starts.
  const live = run([
    "exec",
    executor,
    "node",
    "-e",
    "const fs=require('node:fs');for(const p of fs.readdirSync('/proc').filter(x=>/^\\d+$/.test(x))){let a;try{a=fs.readFileSync('/proc/'+p+'/cmdline','utf8').split('\\0')}catch{continue}if(a[0]==='node'&&a[1]==='dist/infrastructure/executor.js')console.log(/^Seccomp_filters:\\s+(\\d+)/m.exec(fs.readFileSync('/proc/'+p+'/status','utf8'))[1])}",
  ]);
  assert.equal(live.status, 0, live.stderr);
  assert.equal(live.stdout.trim(), String(executorFilters), "The executor must run filtered");

  // Same production flags each time; only the named control changes.
  const start = (flags, command) => run(["run", "--rm", ...executorFlags, ...flags, ...command]);
  const accepted = start([], [image, "node", "-e", ASSERT_ISOLATION]);
  assert.equal(accepted.status, 0, "Production flags must be accepted: " + accepted.stderr);
  const bypassed = start(["--entrypoint", "node"], [image, "-e", ASSERT_ISOLATION]);
  assert.notEqual(bypassed.status, 0, "A bypassed entrypoint must prevent startup");
  assert.match(bypassed.stderr, /Render syscall restrictions are absent/);
  const unconfined = start(
    ["--security-opt", "seccomp=unconfined"],
    [image, "node", "-e", ASSERT_ISOLATION],
  );
  assert.notEqual(unconfined.status, 0, "A missing runtime profile must prevent startup");
  assert.match(unconfined.stderr, /applied no seccomp filter/);
  return {
    runtimeOnly,
    profiled,
    executorFilters,
    bypassedEntrypointRejected: true,
    missingRuntimeProfileRejected: true,
  };
}

/** Real Chromium processes, observed by the executor during a queue render. */
export function verifyRenderedUnderProfile(processes, executorFilters) {
  const browsers = processes.filter((p) =>
    p.argv?.some((a) => a.includes("chrome-headless-shell")),
  );
  assert.ok(browsers.length > 0, "A real browser must have been observed");
  for (const browser of browsers)
    assert.equal(browser.seccompFilters, executorFilters, "Chromium must inherit the profile");
  return { browsers: browsers.length, seccompFilters: executorFilters };
}
