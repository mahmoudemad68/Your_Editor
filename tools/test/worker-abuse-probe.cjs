/* global AbortController, AbortSignal, console, fetch, process, setTimeout */
/**
 * US-422 resource abuse inside the production media-worker container. It uses the worker's own
 * compiled supervisor, validator and derivation code, next to the running worker service.
 * Arguments: the compiled worker directory, a work directory with bomb.mp4 and normal.mp4, and
 * the source duration of each in microseconds.
 */
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const [dist, work, bombUs, normalUs] = process.argv.slice(2);
const load = (file) => require(path.join(dist, "infrastructure", file));
const { ChildProcessJobSupervisor } = load("child-job-supervisor.js");
const { JOB_LIMITS, JOB_LIMIT_MESSAGE } = load("job-resources.js");
const { jobScratchRoot } = load("config.js");
const file = (name) => path.join(work, name);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const cgroup = path.join(
  "/sys/fs/cgroup",
  /^0::(.*)$/m.exec(fs.readFileSync("/proc/self/cgroup", "utf8"))[1],
);
const limit = (name) => fs.readFileSync(path.join(cgroup, name), "utf8").trim();
const event = (name, key) => Number(new RegExp(`^${key} (\\d+)$`, "m").exec(limit(name))[1]);

// Job handlers run in their own process, so they are a module of their own.
fs.writeFileSync(
  file("handlers.cjs"),
  `
const { spawn } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const dist = ${JSON.stringify(dist)};
const { loadMediaWorkerConfig } = require(dist + "/infrastructure/config.js");
const { SandboxedMediaValidator } = require(dist + "/infrastructure/media-validator.js");
const { FFmpegDerivativeProcessor } = require(dist + "/infrastructure/ffmpeg-derivative-processor.js");
const { derivativePlans } = require(dist + "/application/derivative-plan.js");
const forever = () => new Promise(() => setInterval(() => undefined, 1000));

async function derive({ input, durationUs, verdict }) {
  const config = loadMediaWorkerConfig();
  const signal = new AbortController().signal;
  const staged = path.join(os.tmpdir(), "source.bin");
  fs.copyFileSync(input, staged);
  const outcome = await new SandboxedMediaValidator(
    config.validationPolicy, config.ffmpegPath, config.ffprobePath,
  ).validate(staged, signal).then(() => "validated", (error) => error.code ?? error.message);
  fs.writeFileSync(verdict, outcome);
  const source = {
    id: "01900000-0000-7000-8000-000000000001",
    projectId: "01900000-0000-7000-8000-000000000002",
    kind: "video", inspectionStatus: "completed", videoCodec: "h264",
    storageKey: "abuse-proof", contentSha256: "a".repeat(64),
    duration: BigInt(durationUs), sampleRate: null, audioChannels: null,
  };
  const prepared = await new FFmpegDerivativeProcessor(config.ffmpegPath, config.ffprobePath)
    .prepare(source, staged, signal);
  await prepared.generate(derivativePlans(source).find((plan) => plan.variant === "proxy"), signal);
}
exports.bomb = ({ payload }) => derive(payload);
exports.neighbour = async ({ payload }) => {
  await derive(payload);
  fs.writeFileSync(payload.started, "");
  while (!fs.existsSync(payload.release)) await new Promise((done) => setTimeout(done, 50));
  await derive(payload);
};
exports.forks = async () => {
  spawn("sh", ["-c", "while sleep 60 & do :; done"], { stdio: "ignore" });
  await forever();
};
exports.disk = async () => {
  const output = fs.createWriteStream(path.join(os.tmpdir(), "output"));
  for (;;)
    if (!output.write(Buffer.alloc(1048576, 1))) await new Promise((next) => output.once("drain", next));
};
`,
);

function run(exportName, payload = {}, limits = JOB_LIMITS) {
  return new ChildProcessJobSupervisor(limits).run(
    { payload },
    { modulePath: file("handlers.cjs"), exportName },
    new AbortController().signal,
  );
}
const refusal = (job) =>
  job.then(
    () => assert.fail("The abusive job completed"),
    (error) => error.message,
  );
async function serviceReady() {
  const url = `http://127.0.0.1:${process.env.WORKER_HEALTH_PORT || 3200}/ready`;
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, "The worker service must stay ready");
  await response.arrayBuffer();
}

async function main() {
  const report = { memoryMax: limit("memory.max"), pidsMax: limit("pids.max") };
  await serviceReady();
  const neighbour = run("neighbour", {
    input: file("normal.mp4"),
    durationUs: normalUs,
    verdict: file("normal-verdict"),
    started: file("started"),
    release: file("release"),
  });
  // Handled at the end; a rejection before then must not end the process first.
  const neighbourOutcome = neighbour.then(
    () => "completed",
    (error) => "failed: " + error.message,
  );
  while (!fs.existsSync(file("started"))) {
    const early = await Promise.race([neighbourOutcome, pause(50)]);
    assert.equal(early, undefined, "The normal job ended early: " + early);
  }

  // 1. Decompression bomb: a file below 1 MB that needs more memory than one job may use.
  const oomKills = event("memory.events", "oom_kill");
  const bomb = await refusal(
    run("bomb", { input: file("bomb.mp4"), durationUs: bombUs, verdict: file("bomb-verdict") }),
  );
  const bombOomKills = event("memory.events", "oom_kill") - oomKills;
  // The sampled job quota normally acts first; the container's own limit is the backstop.
  assert.ok(bomb === JOB_LIMIT_MESSAGE || bombOomKills > 0, "Not stopped by a limit: " + bomb);
  await serviceReady();
  report.decompressionBomb = {
    bytes: fs.statSync(file("bomb.mp4")).size,
    sampledValidation: fs.readFileSync(file("bomb-verdict"), "utf8"),
    outcome: bomb,
    containerOomKills: bombOomKills,
    memoryPeak: Number(limit("memory.peak")),
  };

  // 2. Processes started outside any job quota reach the container's pids limit. The shell
  //    ends at its first failed fork and leaves the container full.
  const refusedForks = event("pids.events", "max");
  const storm = spawn("sh", ["-c", "while sleep 60 & do :; done"], {
    detached: true,
    stdio: "ignore",
  });
  await new Promise((done) => storm.once("exit", done));
  const saturated = Number(limit("pids.current"));
  try {
    assert.ok(event("pids.events", "max") > refusedForks, "pids_limit was not reached");
    assert.ok(saturated <= Number(report.pidsMax));
    await serviceReady();
  } finally {
    process.kill(-storm.pid, "SIGKILL");
  }
  report.forkStorm = { tasksWhenRefused: saturated };
  while (Number(limit("pids.current")) > saturated / 2) await pause(50);

  // 3. The same storm inside a job ends that job.
  report.forkingJob = await refusal(run("forks"));
  assert.equal(report.forkingJob, JOB_LIMIT_MESSAGE);
  await serviceReady();

  // 4. Disk: the scratch quota (reduced here) ends a job that keeps writing, and the kernel
  //    refuses a file above the container's file-size limit.
  const reduced = { ...JOB_LIMITS, scratchBytes: 64 * 1024 ** 2 };
  report.fillingJob = await refusal(run("disk", {}, reduced));
  assert.equal(report.fillingJob, JOB_LIMIT_MESSAGE);
  const oversized = spawnSync("sh", ["-c", 'truncate -s 13G "$0"', file("oversized")]);
  assert.notEqual(oversized.status, 0, "The file-size limit is absent");
  await serviceReady();

  fs.writeFileSync(file("release"), "");
  report.neighbour = await neighbourOutcome;
  assert.equal(report.neighbour, "completed");
  assert.equal(fs.readFileSync(file("normal-verdict"), "utf8"), "validated");
  // Only this process's jobs: the service may be running one of its own.
  const own = `editagent-job-${process.pid}-`;
  const left = fs.readdirSync(jobScratchRoot()).filter((name) => name.startsWith(own));
  assert.deepEqual(left, [], "Job scratch directories must be removed");
  console.log("US422_ABUSE " + JSON.stringify(report));
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
