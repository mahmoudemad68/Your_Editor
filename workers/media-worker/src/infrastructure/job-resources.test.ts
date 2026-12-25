import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { type JobEnvelope } from "@editagent/domain";
import { JobCancelledError, PermanentJobError } from "../application/job-errors.js";
import { ChildProcessJobSupervisor } from "./child-job-supervisor.js";
import { JOB_LIMIT_MESSAGE, removeStaleJobScratch, type JobLimits } from "./job-resources.js";

const MIB = 1024 ** 2;
const LIMITS: JobLimits = { scratchBytes: 32 * MIB, memoryBytes: 512 * MIB, tasks: 64 };

/** Handlers run in the job process, so they are written to a module of their own. */
const HANDLERS = `
const { spawn } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const media = require(${JSON.stringify(require.resolve("@editagent/media-core"))});
const forever = () => new Promise(() => setInterval(() => undefined, 1000));
const wait = async (file) => {
  while (!fs.existsSync(file)) await new Promise((done) => setTimeout(done, 20));
};
exports.record = async ({ payload }) => {
  const seen = [os.tmpdir(), process.env.PROBE_TMPDIR];
  fs.writeFileSync(path.join(os.tmpdir(), "left-behind"), "x");
  fs.writeFileSync(payload.report, JSON.stringify(seen));
};
exports.bystander = async ({ payload }) => {
  fs.writeFileSync(payload.started, "");
  await wait(payload.release);
};
exports.forks = async () => {
  for (let i = 0; i < 100; i++) spawn("sleep", ["30"], { stdio: "ignore" });
  await forever();
};
exports.memory = async () => {
  globalThis.held = Buffer.alloc(${700 * MIB}, 1);
  await forever();
};
exports.disk = async () => {
  fs.mkdirSync(path.join(os.tmpdir(), "nested"));
  fs.writeFileSync(path.join(os.tmpdir(), "nested", "output"), Buffer.alloc(${40 * MIB}, 1));
  await forever();
};
exports.audio = async ({ payload }) => {
  const id = "01900000-0000-7000-8000-000000000001";
  // The job's own abort signal is not passed on, so only a kill of the group can end FFmpeg.
  await new media.FFmpegAudioAnalyzer(
    media.DEFAULT_AUDIO_ANALYSIS_CONFIG, payload.executable, "supervised",
  ).analyze({
    filePath: payload.file, durationUs: 1000000n, sourceSha256: payload.sha256,
    inputSha256: payload.sha256, inputArtifactId: id,
  });
};
`;

/** Stands in for an FFmpeg that hangs in one of the analyzer's two calls while it holds memory. */
const ffmpegStandIn = (pidFile: string, phase: "version" | "analysis", heldBytes: number) =>
  `#!${process.execPath}
const phase = process.argv.includes("-version") ? "version" : "analysis";
if (phase === "${phase}") {
  process.on("SIGTERM", () => undefined);
  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  globalThis.held = Buffer.alloc(${heldBytes}, 1);
  setTimeout(() => process.exit(1), 10000);
} else process.stdout.write("ffmpeg version 7.1.5\\n");
`;

async function workspace(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "us422-"));
  const scratch = path.join(root, "scratch");
  await mkdir(scratch);
  const modulePath = path.join(root, "handlers.cjs");
  await writeFile(modulePath, HANDLERS);
  const saved = process.env["PROBE_TMPDIR"];
  process.env["PROBE_TMPDIR"] = scratch;
  t.after(async () => {
    if (saved === undefined) delete process.env["PROBE_TMPDIR"];
    else process.env["PROBE_TMPDIR"] = saved;
    await rm(root, { recursive: true, force: true });
  });
  const run = (exportName: string, payload = {}, signal = new AbortController().signal) =>
    new ChildProcessJobSupervisor(LIMITS).run(
      { payload } as JobEnvelope,
      { modulePath, exportName },
      signal,
    );
  return { root, scratch, run };
}

test("US-422 each job gets private scratch space that is removed afterwards", async (t) => {
  const { root, scratch, run } = await workspace(t);
  const report = path.join(root, "report.json");
  await run("record", { report });
  const [temporary, staging] = JSON.parse(await readFile(report, "utf8")) as string[];
  assert.equal(temporary, staging);
  assert.equal(path.dirname(temporary ?? ""), scratch);
  assert.deepEqual(await readdir(scratch), []);
});

for (const abuse of ["forks", "memory", "disk"])
  test(`US-422 a job over its ${abuse} limit is killed and its neighbour completes`, async (t) => {
    const { root, scratch, run } = await workspace(t);
    const started = path.join(root, "started"),
      release = path.join(root, "release");
    const bystander = run("bystander", { started, release });
    while (!existsSync(started)) await new Promise((done) => setTimeout(done, 20));
    await assert.rejects(
      run(abuse),
      (error) => error instanceof PermanentJobError && error.message === JOB_LIMIT_MESSAGE,
    );
    // Only the neighbour's directory is left while it is still running.
    assert.equal((await readdir(scratch)).length, 1);
    await writeFile(release, "");
    await bystander;
    assert.deepEqual(await readdir(scratch), []);
  });

async function audioJob(t: TestContext, phase: "version" | "analysis", heldBytes: number) {
  const { root, scratch, run } = await workspace(t);
  const executable = path.join(root, "ffmpeg"),
    file = path.join(root, "input.wav"),
    pidFile = path.join(root, "ffmpeg.pid");
  await writeFile(executable, ffmpegStandIn(pidFile, phase, heldBytes), { mode: 0o755 });
  await writeFile(file, "audio");
  const sha256 = createHash("sha256").update("audio").digest("hex");
  const ffmpegPid = async () => Number(await readFile(pidFile, "utf8").catch(() => "0"));
  return {
    scratch,
    ffmpegPid,
    start: (signal?: AbortSignal) => run("audio", { executable, file, sha256 }, signal),
    assertFfmpegGone: async () => {
      const pid = await ffmpegPid();
      assert.ok(pid > 0, "FFmpeg did not start");
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    },
  };
}

for (const phase of ["version", "analysis"] as const) {
  test(`US-422 an audio job whose FFmpeg ${phase} call is over the memory limit is killed`, async (t) => {
    const { scratch, start, assertFfmpegGone } = await audioJob(t, phase, 700 * MIB);
    await assert.rejects(
      start(),
      (error) => error instanceof PermanentJobError && error.message === JOB_LIMIT_MESSAGE,
    );
    await assertFfmpegGone();
    assert.deepEqual(await readdir(scratch), []);
  });

  test(`US-422 a cancelled audio job leaves no FFmpeg from its ${phase} call`, async (t) => {
    const { scratch, start, ffmpegPid, assertFfmpegGone } = await audioJob(t, phase, 0);
    const cancel = new AbortController();
    const job = start(cancel.signal);
    // Handled below; an early failure must not be reported as unhandled.
    job.catch(() => undefined);
    while (!(await ffmpegPid())) await new Promise((done) => setTimeout(done, 20));
    cancel.abort(new JobCancelledError());
    await assert.rejects(job, JobCancelledError);
    await assertFfmpegGone();
    assert.deepEqual(await readdir(scratch), []);
  });
}

test("US-422 startup removes scratch of dead workers only", async (t) => {
  const { scratch, run, root } = await workspace(t);
  const release = path.join(root, "release"),
    started = path.join(root, "started");
  // This process is alive, but it did not start at tick 1: the PID was reused.
  await mkdir(path.join(scratch, `editagent-job-${process.pid}-1-reused`));
  await mkdir(path.join(scratch, "unrelated"));
  const live = run("bystander", { started, release });
  while (!existsSync(started)) await new Promise((done) => setTimeout(done, 20));
  await removeStaleJobScratch(scratch);
  const left = await readdir(scratch);
  assert.equal(left.length, 2);
  assert.ok(left.includes("unrelated"));
  await writeFile(release, "");
  await live;
});
