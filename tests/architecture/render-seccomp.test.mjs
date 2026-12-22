import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { DENIED } from "../../tools/render/seccomp-proof.mjs";

// The production container is proved by tools/render/integration.mjs. These run
// the same launcher and probe on the host, where --base stands in for the
// container runtime's own filter.
const probe = path.resolve("tools/render/seccomp-probe.pl");
let directory, launcher;

function run(bin, args) {
  const result = spawnSync(bin, args, { encoding: "utf8", timeout: 60000 });
  if (result.error) throw result.error;
  return result;
}
const based = (...command) => run("perl", [probe, "--base", ...command]);

before(() => {
  directory = mkdtempSync(path.join(tmpdir(), "render-seccomp-"));
  launcher = path.join(directory, "launcher");
  const source = path.resolve("packages/media-core/native/render-seccomp.c");
  const built = run("cc", ["-O2", "-Wall", "-Wextra", "-Werror", source, "-o", launcher]);
  assert.equal(built.status, 0, built.stderr);
});
after(() => rmSync(directory, { recursive: true, force: true }));

test("the launcher denies cross-process access and memfd_create, and only it does", () => {
  const control = JSON.parse(based("perl", probe).stdout);
  const profiled = JSON.parse(based(launcher, "perl", probe).stdout);
  for (const call of DENIED) {
    assert.equal(control[call], "ok", call + " control");
    assert.equal(profiled[call], "EPERM", call);
  }
  assert.equal(Number(profiled.seccompFilters), Number(control.seccompFilters) + 1);
});

test("the launcher refuses to hide a missing runtime control", () => {
  const unprivileged = run("setpriv", ["--no-new-privs", launcher, "true"]);
  assert.equal(unprivileged.status, 125);
  assert.match(unprivileged.stderr, /applied no seccomp filter/);
  const privileged = run(launcher, ["true"]);
  assert.equal(privileged.status, 125);
  assert.match(privileged.stderr, /no-new-privileges is not set/);
});

test("the self-check passes only under the profile", () => {
  assert.equal(run(launcher, ["--check"]).status, 125);
  assert.equal(based(launcher, "--check").status, 125);
  assert.equal(based(launcher, launcher, "--check").status, 0);
});

test("other syscall ABIs cannot reach the denied calls", () => {
  // x32 ptrace is 521 with the ABI bit; i386 ptrace is 26 through int 0x80.
  const x32 = based(
    launcher,
    "perl",
    "-e",
    "syscall(0x40000000 + 521, 16, 0x7fffffff, 0, 0); print $! + 0",
  );
  assert.equal(x32.stdout, "1", "EPERM");
  const source = path.join(directory, "i386.c"),
    binary = path.join(directory, "i386");
  writeFileSync(
    source,
    'int main(void){long r;__asm__ volatile("int $0x80":"=a"(r):"a"(26),"b"(16),"c"(0x7fffffff),"d"(0),"S"(0):"memory","r8","r9","r10","r11");return 0;}',
  );
  assert.equal(run("cc", [source, "-o", binary]).status, 0);
  assert.equal(based(launcher, binary).signal, "SIGSYS");
});

test("only the executor image is wired to the launcher and nothing overrides it", () => {
  const stages = readFileSync("workers/render-worker/Dockerfile", "utf8").split(/^FROM /m);
  const stage = (name) => stages.find((s) => s.split("\n")[0].endsWith(" AS " + name));
  const entrypoint = 'ENTRYPOINT ["/usr/local/bin/editagent-render-seccomp"]';
  assert.ok(stage("executor").includes(entrypoint));
  assert.equal(stage("coordinator").includes("ENTRYPOINT"), false);
  for (const file of ["compose.yaml", "compose.staging.yaml"]) {
    const service = /^ {2}render-executor:\n((?: {4}.*\n|\n)+)/m.exec(readFileSync(file, "utf8"));
    assert.ok(service, file);
    assert.doesNotMatch(service[1], /entrypoint:|command:|seccomp|privileged|cap_add/);
  }
});
