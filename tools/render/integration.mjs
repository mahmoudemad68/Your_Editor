import { createRequire } from "node:module";
import { URL } from "node:url";
import process from "node:process";
import console from "node:console";
import { setTimeout, clearTimeout } from "node:timers";
/** No skipped Docker tests: exact production images, real queue, Chromium, FFprobe and S3. */
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { runGraduationDemo } from "./graduation-demo.mjs";
import { randomBytes, createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { Pool } from "pg";
import {
  S3Client,
  CreateBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { startIntegrationServices } from "../../tests/integration/support/containers.mjs";
import { buildRenderImages } from "./build.mjs";
import { verifyEmojiFrame } from "./emoji-golden.mjs";
import { verifyStorageReadiness, verifyStorageStartup } from "./readiness-proof.mjs";
import { verifyEditingArtifacts } from "./editing-verify.mjs";
import { registerAudioCutFixtures } from "./audio-cut-fixtures.mjs";
import { verifyAudioCutArtifacts } from "./audio-cut-verify.mjs";
import { verifyMix } from "./audio-mix-check.mjs";
import { verifyFontFallback } from "./font-check.mjs";
import { prepareProfileFixtures } from "./profile-fixtures.mjs";
import { verifyBlurredReframe, verifyTrackedReframe, verifyTrackedZoom } from "./reframe-check.mjs";
import { prepareCutFixtures } from "./editing-fixtures.mjs";
import { assertCoordinatorMemory } from "./coordinator-memory.mjs";
import { verifySeccompProfile, verifyRenderedUnderProfile } from "./seccomp-proof.mjs";
import { verifyRenderContainers } from "./isolation-proof.mjs";
import {
  solidHash,
  verifyGoldenFrames,
  verifyAudioOffsets,
  verifySeparateAudioTrack,
} from "./golden-frames.mjs";
const root = new URL("../../", import.meta.url).pathname;
// Focused local diagnosis still uses real production containers/services; required CI
// runs the default command, which always includes the existing rendering regressions.
const editingOnly = process.argv.includes("--editing-only");
const docker = (args) => execFileSync("docker", args, { encoding: "utf8", maxBuffer: 2097152 });

/** Test-process lifecycle only; production worker/executor supervision stays unchanged. */
function launch(bin, args, options) {
  const output = createWriteStream(options.log, { flags: "w", mode: 0o600 });
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let ended = false,
    bytes = 0;
  const capture = (chunk) => {
    if (bytes < 2_097_152) output.write(chunk.subarray(0, 2_097_152 - bytes));
    bytes += chunk.length;
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const exit = new Promise((resolve) => {
    child.once("error", () => {
      ended = true;
      output.end();
      resolve(-1);
    });
    child.once("exit", (code) => {
      ended = true;
      output.end();
      resolve(code ?? -1);
    });
  });
  return {
    exited: () => ended,
    async wait(ms) {
      let timer;
      try {
        return await Promise.race([
          exit,
          new Promise((resolve) => {
            timer = setTimeout(() => {
              if (!ended) child.kill("SIGKILL");
              resolve(-1);
            }, ms);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      if (ended) return;
      child.kill("SIGTERM");
      let timer;
      try {
        await Promise.race([
          exit,
          new Promise((resolve) => {
            timer = setTimeout(() => {
              if (!ended) child.kill("SIGKILL");
              resolve();
            }, 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
/** Only kernel messages from this run are searched for OOM victims. */
const journalSince = "@" + Math.floor(Date.now() / 1000);
/**
 * Cgroup counters of one container, cumulative since it started. Each source fails
 * independently into `unavailable`; nothing here asserts or throws. The coordinator's
 * counters are judged once, after the last step, by assertCoordinatorMemory.
 */
function containerMemory(name) {
  const evidence = {},
    unavailable = [];
  const run = (bin, args) => {
    const result = spawnSync(bin, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 8_388_608,
    });
    if (result.error) throw result.error;
    return result;
  };
  const collect = (source, read) => {
    try {
      read();
    } catch (error) {
      const reason = String(error?.message ?? error).trim();
      unavailable.push(`${source}: ${reason.slice(0, 300)}`);
    }
  };
  let id;
  collect("inspect", () => {
    const format = "{{.Id}} {{.State.Status}} {{.State.OOMKilled}}";
    const result = run("docker", ["inspect", "--format", format, name]);
    if (result.status !== 0) throw new Error(result.stderr || "exit " + result.status);
    const [containerId, status, oomKilled] = result.stdout.trim().split(" ");
    id = containerId;
    evidence.status = status;
    evidence.oomKilledFlag = oomKilled === "true";
  });
  collect("cgroup", () => {
    // grep, not node: a second runtime would itself consume the memory being measured.
    const files = ["memory.events", "memory.peak", "memory.max", "pids.peak", "pids.max"];
    const paths = files.map((file) => "/sys/fs/cgroup/" + file);
    const result = run("docker", ["exec", name, "grep", "-H", "", ...paths]);
    const read = (file, key = "") => {
      const prefix = `/sys/fs/cgroup/${file}:${key}`;
      const line = result.stdout.split("\n").find((x) => x.startsWith(prefix));
      const value = line?.slice(prefix.length).trim();
      return /^\d+$/.test(value ?? "") ? Number(value) : (value ?? null);
    };
    evidence.oom = read("memory.events", "oom ");
    evidence.oomKill = read("memory.events", "oom_kill ");
    evidence.peakBytes = read("memory.peak");
    evidence.maxBytes = read("memory.max");
    evidence.pidsPeak = read("pids.peak");
    evidence.pidsMax = read("pids.max");
    if (result.status !== 0) throw new Error(result.stderr || "exit " + result.status);
  });
  collect("kernel", () => {
    if (!id) throw new Error("container id unknown");
    // No sudo: readable only when the caller already belongs to adm/systemd-journal.
    const result = run("journalctl", ["-k", "--no-pager", "-o", "cat", "--since", journalSince]);
    // Without that membership journalctl can exit 0 with no entries and only a hint.
    if (result.status !== 0 || /not seeing messages|insufficient permissions/i.test(result.stderr))
      throw new Error(result.stderr || "exit " + result.status);
    const lines = result.stdout.split("\n");
    evidence.killed = lines
      .filter((line) => line.includes("oom-kill:") && line.includes(id))
      .slice(-10)
      .map((line) => {
        const [, task, pid] = /,task=(.*),pid=(\d+)/.exec(line) ?? [];
        const kill = lines.find((x) => x.includes(`Killed process ${pid} (`));
        const rss = /anon-rss:(\d+)kB/.exec(kill ?? "")?.[1];
        return {
          task: task ?? null,
          pid: pid ? Number(pid) : null,
          anonRssKiB: rss ? Number(rss) : null,
          constraint: /constraint=(\w+)/.exec(line)?.[1] ?? null,
        };
      });
  });
  return unavailable.length ? { ...evidence, unavailable } : evidence;
}
/** Coordinator telemetry of every recorded step; null evidence means it could not be read. */
const coordinatorMemory = [];
/** Prints one greppable line per container; never throws, so a step's own error always wins. */
function recordMemory(step, result) {
  const record = { step, evidence: null };
  coordinatorMemory.push(record);
  for (const [marker, name] of [
    ["COORDINATOR_MEMORY", coordinator],
    ["EXECUTOR_MEMORY", executor],
  ])
    try {
      const evidence = containerMemory(name);
      if (name === coordinator) record.evidence = evidence;
      console.log(marker + " " + JSON.stringify({ step, ...result, ...evidence }));
    } catch {
      /* missing coordinator evidence fails the proof at the end, not here */
    }
}
const nonce = randomBytes(6).toString("hex"),
  network = "render-proof-" + nonce,
  executor = "render-executor-" + nonce,
  coordinator = "render-coordinator-" + nonce,
  work = "render-work-" + nonce,
  control = "render-control-" + nonce;
if (!process.argv.includes("--no-build")) await buildRenderImages();
const services = await startIntegrationServices({
  browserLoopbackCors: process.argv.includes("--graduation-demo"),
});
const s3 = new S3Client({
  endpoint: services.minio.endpoint,
  region: services.minio.region,
  credentials: services.minio.credentials,
  forcePathStyle: true,
});
const pool = new Pool({ connectionString: services.postgres.url });
try {
  for (const f of (await readdir(root + "apps/api/migrations"))
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await pool.query(await readFile(root + "apps/api/migrations/" + f, "utf8"));
  await s3.send(new CreateBucketCommand({ Bucket: "editagent" }));
  docker(["network", "create", "--internal", network]);
  for (const [alias, service] of Object.entries(services).filter(([k]) =>
    ["postgres", "redis", "minio"].includes(k),
  ))
    docker(["network", "connect", "--alias", alias, network, service.container.getId()]);
  for (const [name, size] of [
    [work, "2147483648"],
    [control, "8388608"],
  ])
    docker([
      "volume",
      "create",
      "--driver",
      "local",
      "--opt",
      "type=tmpfs",
      "--opt",
      "device=tmpfs",
      "--opt",
      `o=size=${size},uid=10001,gid=10001,mode=0700,nosuid,nodev,noexec`,
      name,
    ]);
  const limits = [
    "--user",
    "10001:10001",
    "--init",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--ulimit",
    "fsize=1073741824:1073741824",
    "--ulimit",
    "nofile=1024:1024",
    "--mount",
    `type=volume,source=${work},target=/render-work`,
    "--mount",
    `type=volume,source=${control},target=/run/render`,
  ];
  const executorFlags = [
    ...limits,
    "--network",
    "none",
    "--cpus",
    "2",
    "--memory",
    "6g",
    "--memory-swap",
    "6g",
    "--pids-limit",
    "256",
    "--shm-size",
    "1g",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,noexec,size=2147483648,mode=1777",
  ];
  docker(["run", "-d", "--name", executor, ...executorFlags, "editagent-render-executor:test"]);
  const database = new URL(services.postgres.url);
  database.hostname = "postgres";
  database.port = "5432";
  const environment = {
    DATABASE_URL: database.toString(),
    REDIS_URL: "redis://redis:6379",
    S3_ENDPOINT: "http://minio:9000",
    S3_BUCKET: "editagent",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: services.minio.credentials.accessKeyId,
    S3_SECRET_ACCESS_KEY: services.minio.credentials.secretAccessKey,
    EDITAGENT_RENDER_QUEUE: "render-idle",
  };
  docker(["network", "disconnect", network, services.minio.container.getId()]);
  docker([
    "run",
    "-d",
    "--name",
    coordinator,
    ...limits,
    "--network",
    network,
    "--cpus",
    "1",
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--pids-limit",
    "64",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,noexec,size=67108864,mode=1777",
    ...Object.entries(environment).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    "editagent-render-coordinator:test",
  ]);
  let startupReadiness;
  try {
    startupReadiness = verifyStorageStartup(coordinator);
  } finally {
    docker(["network", "connect", "--alias", "minio", network, services.minio.container.getId()]);
  }
  const inspect = JSON.parse(docker(["inspect", executor]))[0];
  assert.equal(inspect.Config.User, "10001:10001");
  assert.equal(inspect.HostConfig.NetworkMode, "none");
  assert.equal(inspect.HostConfig.Privileged, false);
  assert.deepEqual(inspect.HostConfig.CapDrop, ["ALL"]);
  assert.equal(inspect.HostConfig.ReadonlyRootfs, true);
  assert.equal(inspect.HostConfig.PidsLimit, 256);
  assert.ok(inspect.HostConfig.SecurityOpt.includes("no-new-privileges:true"));
  assert.ok(
    !inspect.HostConfig.SecurityOpt.some((x) => x.startsWith("seccomp=")),
    "Docker default seccomp must remain in force",
  );
  assert.ok(inspect.Mounts.every((x) => x.Type === "volume"));
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      if (
        docker(["inspect", "--format", "{{.State.Health.Status}}", coordinator]).trim() ===
        "healthy"
      )
        break;
    } catch {
      /* cleanup tolerates already removed test resources */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(
    docker(["inspect", "--format", "{{.State.Health.Status}}", coordinator]).trim(),
    "healthy",
    docker(["logs", executor]),
  );
  const readiness = await verifyStorageReadiness({
    coordinator,
    storage: services.minio.container.getId(),
    network,
  });
  const artifactDir = root + ".local/render-batch";
  await mkdir(artifactDir, { recursive: true });
  await rm(artifactDir + "/report.json", { force: true });
  await writeFile(
    artifactDir + "/readiness.json",
    JSON.stringify({ startup: startupReadiness, ...readiness }, null, 2) + "\n",
  );
  // Fixed samples and analytic expected hashes exist before any timeline render.
  const expectedBlack = solidHash(0),
    expectedWhite = solidHash(255);
  const sourceFile = artifactDir + "/black-white-source.mp4";
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=black:s=64x64:r=30:d=1",
    "-f",
    "lavfi",
    "-i",
    "color=white:s=64x64:r=30:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=880:sample_rate=48000:duration=1",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a]concat=n=2:v=0:a=1[a]",
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:a",
    "aac",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "1",
    sourceFile,
  ]);
  const sourceBytes = await readFile(sourceFile),
    sha = createHash("sha256").update(sourceBytes).digest("hex");
  const { createUuidV7 } = createRequire(
    new URL("../../workers/render-worker/package.json", import.meta.url),
  )("@editagent/domain");
  const newId = () => createUuidV7(Date.now(), randomBytes(10)),
    fixtureProject = newId(),
    fixtureSource = newId();
  const sourceKey = `projects/${fixtureProject}/media/sha256/${sha}`;
  await pool.query(
    "INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'Timeline proof',0,0)",
    [fixtureProject],
  );
  await pool.query(
    `INSERT INTO media_assets(id,project_id,kind,storage_key,display_filename,mime_type,byte_size,content_sha256,upload_state,duration,created_at,updated_at,inspection_status,container,video_codec,audio_codec,audio_channels,sample_rate,width,height,frame_rate_numerator,frame_rate_denominator,frame_rate_mode,validation_status,validation_policy_signature,validation_source_sha256,validation_checked_at)
     VALUES($1,$2,'video',$3,'black-white.mp4','video/mp4',$4,$5,'uploaded',2000000,0,0,'completed','mp4','h264','aac',1,48000,64,64,30,1,'constant','validated',$6,$5,0)`,
    [fixtureSource, fixtureProject, sourceKey, sourceBytes.length, sha, "a".repeat(64)],
  );
  await s3.send(
    new PutObjectCommand({
      Bucket: "editagent",
      Key: sourceKey,
      Body: sourceBytes,
      ContentType: "video/mp4",
    }),
  );
  docker([
    "exec",
    executor,
    "node",
    "-e",
    `const assert=require('node:assert/strict');Promise.all(['http://169.254.169.254','http://1.1.1.1','http://minio:9000'].map(async u=>{let reached=false;try{await fetch(u,{signal:AbortSignal.timeout(500)});reached=true;}catch{}assert.equal(reached,false,'Network egress must fail');})).catch(e=>{console.error(e);process.exitCode=1;});`,
  ]);
  let missingControlsRejected = false;
  try {
    docker([
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      "10001:10001",
      "--read-only",
      "--cap-drop",
      "ALL",
      // Reach the executor's own check: the image entrypoint would refuse first.
      "--entrypoint",
      "node",
      "editagent-render-executor:test",
      "-e",
      "require('./dist/infrastructure/security.js').assertRenderIsolation()",
    ]);
  } catch {
    missingControlsRejected = true;
  }
  assert.equal(
    missingControlsRejected,
    true,
    "Missing mandatory isolation controls must prevent startup",
  );
  const seccomp = await verifySeccompProfile({
    executor,
    executorFlags,
    image: "editagent-render-executor:test",
  });
  const isolation = await verifyRenderContainers({
    coordinator,
    coordinatorImage: "editagent-render-coordinator:test",
    executor,
  });
  console.log("US422_RENDER_ISOLATION", JSON.stringify(isolation));
  const script = await readFile(new URL("./proof.cjs", import.meta.url), "utf8");
  async function runProof(step, script) {
    return await new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const child = spawn("docker", ["exec", "-i", coordinator, "node"], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      const watchdog = setTimeout(() => child.kill("SIGKILL"), 600000);
      let text = "";
      child.stdout.on("data", (b) => {
        text += b;
        process.stdout.write(b);
      });
      child.once("error", (error) => {
        clearTimeout(watchdog);
        recordMemory(step, { outcome: "failed", exit: null, elapsedMs: Date.now() - startedAt });
        reject(error);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(watchdog);
        // A signal here means the docker client died (for example the watchdog above);
        // a kill inside the container arrives as exit code 137 with no signal.
        recordMemory(step, {
          outcome: code === 0 ? "passed" : "failed",
          exit: code,
          signal,
          elapsedMs: Date.now() - startedAt,
        });
        if (code === 0) resolve(text);
        else reject(new Error("Production render proof failed " + code));
      });
      child.stdin.end(script);
    });
  }
  // Counters are cumulative, so the first proof needs a starting point to compare with.
  recordMemory("baseline", { outcome: "started" });
  const output = editingOnly ? "" : await runProof("render", script);
  function parseEvidence(output, marker) {
    const line = output.split("\n").find((x) => x.startsWith(marker + " "));
    assert.ok(line, "Production proof did not return " + marker);
    return JSON.parse(line.slice(marker.length + 1));
  }
  const report = editingOnly ? {} : parseEvidence(output, "RENDER_EVIDENCE");
  report.readiness = { startup: startupReadiness, ...readiness };
  const timelineScript =
    `require('node:process').env.EDITAGENT_PROOF_PROJECT=${JSON.stringify(fixtureProject)};require('node:process').env.EDITAGENT_PROOF_SOURCE=${JSON.stringify(fixtureSource)};\n` +
    (await readFile(new URL("./timeline-proof.cjs", import.meta.url), "utf8"));
  const timelineOutput = editingOnly ? "" : await runProof("timeline", timelineScript);
  const timelineReport = editingOnly ? {} : parseEvidence(timelineOutput, "TIMELINE_EVIDENCE");
  const cutSources = await prepareCutFixtures({
    pool,
    s3,
    project: fixtureProject,
    newId,
    directory: artifactDir,
  });
  const editingOutput = await runProof(
    "editing",
    `require('node:process').env.EDITAGENT_PROOF_PROJECT=${JSON.stringify(fixtureProject)};require('node:process').env.EDITAGENT_PROOF_SOURCE=${JSON.stringify(fixtureSource)};require('node:process').env.EDITAGENT_CUT_SOURCES=${JSON.stringify(JSON.stringify(cutSources))};\n` +
      (await readFile(new URL("./editing-proof.cjs", import.meta.url), "utf8")),
  );
  const editingReport = parseEvidence(editingOutput, "EDITING_EVIDENCE");
  const audioSources = await registerAudioCutFixtures({
    pool,
    s3,
    project: fixtureProject,
    newId,
    directory: artifactDir,
  });
  const audioOutput = await runProof(
    "audio-cut",
    `require('node:process').env.EDITAGENT_PROOF_PROJECT=${JSON.stringify(fixtureProject)};require('node:process').env.EDITAGENT_AUDIO_CUT_SOURCES=${JSON.stringify(JSON.stringify(audioSources))};\n` +
      (await readFile(new URL("./audio-cut-proof.cjs", import.meta.url), "utf8")),
  );
  const audioReport = parseEvidence(audioOutput, "AUDIO_EVIDENCE");
  assert.equal(
    new Set(audioReport.artifacts.map((a) => a.label)).size,
    audioReport.artifacts.length,
    "Independent artifact labels must be unique before downloading evidence",
  );
  for (const artifact of [...audioReport.artifacts, audioReport.negativeArtifact]) {
    const object = await s3.send(new GetObjectCommand({ Bucket: "editagent", Key: artifact.key }));
    await writeFile(
      artifactDir + "/" + artifact.label + ".mp4",
      await object.Body.transformToByteArray(),
    );
  }
  audioReport.independentVerification = verifyAudioCutArtifacts(artifactDir, audioReport);
  // Sample counts alone cannot prove content. A real same-length silent
  // replacement passes timing but MUST fail the authored beep/content oracle.
  const semanticSource = audioReport.artifacts.find((a) => a.label === "qa53-25-backward"),
    semanticFile = artifactDir + "/qa53r-silent-replacement.mp4";
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      artifactDir + "/" + semanticSource.label + ".mp4",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=stereo",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-af",
      "atrim=end_sample=86400",
      "-c:a",
      "aac",
      "-movie_timescale",
      "48000",
      semanticFile,
    ],
    { timeout: 10000 },
  );
  const semanticProbe = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", semanticFile], {
      encoding: "utf8",
      timeout: 10000,
    }),
  );
  assert.equal(semanticProbe.streams.find((s) => s.codec_type === "audio").duration_ts, 86400);
  const semanticSha256 = createHash("sha256")
    .update(await readFile(semanticFile))
    .digest("hex");
  assert.throws(
    () =>
      verifyAudioCutArtifacts(artifactDir, {
        ...audioReport,
        artifacts: [
          {
            ...semanticSource,
            label: "qa53r-silent-replacement",
            sha256: semanticSha256,
          },
        ],
      }),
    /audible aligned beep/,
  );
  audioReport.sameLengthSilentReplacementRejectedByContentOracle = true;
  audioReport.runtimeSemanticAudioValidation = "NOT_CLAIMED";
  audioReport.resourceObservation = JSON.parse(
    docker([
      "exec",
      executor,
      "node",
      "-e",
      "const fs=require('fs');const read=p=>{try{return fs.readFileSync('/sys/fs/cgroup/'+p,'utf8').trim()}catch{return null}};console.log(JSON.stringify({scope:'whole-production-suite-including-17-segment-renders',memoryPeakBytes:read('memory.peak'),memoryLimitBytes:read('memory.max'),pidsPeak:read('pids.peak'),pidsLimit:read('pids.max')}));",
    ]),
  );
  if (audioReport.resourceObservation.memoryPeakBytes)
    assert.ok(BigInt(audioReport.resourceObservation.memoryPeakBytes) <= 6442450944n);
  if (audioReport.resourceObservation.pidsPeak)
    assert.ok(Number(audioReport.resourceObservation.pidsPeak) <= 256);
  await writeFile(artifactDir + "/audio-report.json", JSON.stringify(audioReport, null, 2) + "\n");
  if (!editingOnly) {
    const profileFixtures = await prepareProfileFixtures({
      pool,
      s3,
      project: fixtureProject,
      newId,
      directory: artifactDir,
    });
    const profileReport = parseEvidence(
      await runProof(
        "profiles",
        `require('node:process').env.EDITAGENT_PROOF_PROJECT=${JSON.stringify(fixtureProject)};require('node:process').env.EDITAGENT_PROFILE_FIXTURES=${JSON.stringify(JSON.stringify(profileFixtures))};\n` +
          (await readFile(new URL("./profile-proof.cjs", import.meta.url), "utf8")),
      ),
      "PROFILE_EVIDENCE",
    );
    for (const artifact of profileReport.artifacts) {
      const file = artifactDir + "/" + artifact.label + ".mp4";
      const object = await s3.send(
        new GetObjectCommand({ Bucket: "editagent", Key: artifact.key }),
      );
      await writeFile(file, await object.Body.transformToByteArray());
      const { streams } = JSON.parse(
        execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file], {
          encoding: "utf8",
        }),
      );
      const video = streams.find((s) => s.codec_type === "video");
      assert.deepEqual([video.width, video.height], [artifact.width, artifact.height]);
      assert.equal(Number(video.nb_frames), artifact.seconds * 30);
      assert.equal(streams.filter((s) => s.codec_type === "audio").length, artifact.silent ? 0 : 1);
      if (artifact.label === "reframe-tracked") artifact.pixels = verifyTrackedReframe(file);
      if (artifact.label === "reframe-blurred") artifact.pixels = verifyBlurredReframe(file);
      if (artifact.mix) artifact.sound = verifyMix(file, artifact.mix);
      if (artifact.label === "zoom-tracked")
        artifact.pixels = verifyTrackedZoom(file, artifact.zoom);
    }
    profileReport.fontPixels = verifyFontFallback(
      ...["fonts-project", "fonts-inter", "fonts-installed"].map(
        (label) => `${artifactDir}/${label}.mp4`,
      ),
    );
    await writeFile(
      artifactDir + "/profile-report.json",
      JSON.stringify(profileReport, null, 2) + "\n",
    );
    report.profiles = profileReport;
  }
  const processCheck = JSON.parse(
    docker([
      "exec",
      executor,
      "node",
      "-e",
      `const fs=require('node:fs');const identities=${JSON.stringify([])};console.log(JSON.stringify({temp:fs.readdirSync('/tmp').filter(n=>n.startsWith('render-'))}));`,
    ]),
  );
  assert.deepEqual(
    processCheck.temp,
    [],
    "Cancelled edit must remove the executor temporary workspace",
  );
  for (const identity of editingReport.cancelProcesses) {
    const alive = docker([
      "exec",
      executor,
      "node",
      "-e",
      `const fs=require('node:fs');try{const raw=fs.readFileSync('/proc/${identity.pid}/stat','utf8');const p=raw.slice(raw.lastIndexOf(')')+2).split(' ');console.log(p[19]===${JSON.stringify(identity.start)}?'alive':'gone');}catch{console.log('gone');}`,
    ]).trim();
    assert.equal(alive, "gone", "Cancelled owned process identity must disappear");
  }
  for (const original of [{ key: sourceKey, sha256: sha }, ...cutSources, ...audioSources]) {
    const current = await s3.send(new GetObjectCommand({ Bucket: "editagent", Key: original.key }));
    assert.equal(
      createHash("sha256")
        .update(await current.Body.transformToByteArray())
        .digest("hex"),
      original.sha256,
    );
  }
  editingReport.originalObjectHashesVerified = true;
  editingReport.ownedProcessesAbsent = true;
  for (const artifact of editingReport.artifacts) {
    const object = await s3.send(new GetObjectCommand({ Bucket: "editagent", Key: artifact.key }));
    await writeFile(
      artifactDir + "/" + artifact.label + ".mp4",
      await object.Body.transformToByteArray(),
    );
  }
  editingReport.independentVerification = verifyEditingArtifacts(artifactDir, editingReport);
  await writeFile(
    artifactDir + "/editing-report.json",
    JSON.stringify(editingReport, null, 2) + "\n",
  );
  if (!editingOnly) {
    timelineReport.expectedBlack = expectedBlack;
    timelineReport.expectedWhite = expectedWhite;
    for (const artifact of timelineReport.artifacts) {
      const object = await s3.send(
        new GetObjectCommand({ Bucket: "editagent", Key: artifact.key }),
      );
      const file = artifactDir + "/" + artifact.label + ".mp4";
      await writeFile(file, await object.Body.transformToByteArray());
    }
    for (const artifact of timelineReport.artifacts) {
      const file = artifactDir + "/" + artifact.label + ".mp4";
      const details = JSON.parse(
        execFileSync(
          "ffprobe",
          ["-v", "error", "-show_format", "-show_streams", "-of", "json", file],
          { encoding: "utf8" },
        ),
      );
      const v = details.streams.find((x) => x.codec_type === "video");
      const dimension = artifact.label.startsWith("emoji-") ? 128 : 64;
      assert.equal(v.width, dimension);
      assert.equal(v.height, dimension);
      assert.equal(v.avg_frame_rate, artifact.label === "fractional-cut" ? "30000/1001" : "30/1");
      artifact.ffprobe = {
        fps: v.avg_frame_rate,
        width: v.width,
        height: v.height,
        duration: details.format.duration,
        codec: v.codec_name,
        audio: details.streams.find((x) => x.codec_type === "audio")?.codec_name,
      };
      if (artifact.label === "emoji-tofu-control" || artifact.label === "emoji-unjoined-control") {
        assert.throws(
          () => verifyEmojiFrame(file, "emoji-woman-technologist"),
          /colored glyph|glyph color\/shape error/,
        );
        artifact.goldenFrames = { negativeVisualControlRejected: true };
      } else
        artifact.goldenFrames = artifact.label.startsWith("emoji-")
          ? verifyEmojiFrame(file, artifact.label)
          : verifyGoldenFrames(file, artifact.label);
      if (artifact.label.startsWith("emoji-"))
        execFileSync("ffmpeg", [
          "-v",
          "error",
          "-y",
          "-i",
          file,
          "-vf",
          "select=eq(n\\,15)",
          "-frames:v",
          "1",
          "-threads",
          "1",
          artifactDir + "/" + artifact.label + ".png",
        ]);
      if (artifact.label === "cut-offset-gap") artifact.audioOffsets = verifyAudioOffsets(file);
      if (artifact.label === "audio-track-offset")
        artifact.audioOffsets = verifySeparateAudioTrack(file);
    }
    const emoji = timelineReport.artifacts.find((a) => a.label === "emoji-grinning"),
      repeatedEmoji = timelineReport.artifacts.find((a) => a.label === "emoji-grinning-repeat");
    assert.equal(
      emoji.goldenFrames.frameSha256,
      repeatedEmoji.goldenFrames.frameSha256,
      "Actual emoji pixels must repeat exactly across two logical renders",
    );
    timelineReport.emojiPixelsRepeatExactly = true;
    report.timeline = timelineReport;
    const expatVersion = docker([
      "exec",
      executor,
      "node",
      "-e",
      "const fs=require('node:fs');const b=fs.readFileSync('/usr/local/lib/libexpat.so.1');if(!b.includes(Buffer.from('expat_2.9.0')))throw new Error('Unexpected Expat version');console.log(JSON.stringify({version:'2.9.0',sha256:require('node:crypto').createHash('sha256').update(b).digest('hex')}))",
    ]);
    assert.ok(
      report.firstProcesses.some((p) => p.expatLibrary?.startsWith("/usr/local/lib/libexpat.so.1")),
      "Real Chrome must load the fixed Expat library",
    );
    const browsers = report.firstProcesses.filter((p) =>
      p.argv?.some((a) => a.includes("chrome-headless-shell")),
    );
    assert.ok(browsers.length > 0 && browsers.every((p) => p.uid === "10001"));
    for (const [name, processes] of Object.entries({
      render: report.firstProcesses,
      cancellation: report.cancellationProcesses,
    }))
      seccomp[name] = verifyRenderedUnderProfile(processes, seccomp.executorFilters);
    const coordinatorIdentity = docker([
      "exec",
      coordinator,
      "node",
      "-p",
      "process.getuid()+':'+process.getgid()",
    ]).trim();
    assert.equal(coordinatorIdentity, "10001:10001");
    report.emojiFont = JSON.parse(
      docker([
        "exec",
        executor,
        "node",
        "-e",
        "const fs=require('node:fs'),h=require('node:crypto');const sha=p=>h.createHash('sha256').update(fs.readFileSync(p)).digest('hex');console.log(JSON.stringify({name:'Noto Color Emoji',version:'2.051',license:'SIL OFL 1.1',sha256:sha('/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'),licenseSha256:sha('/usr/local/share/editagent/noto-emoji/LICENSE')}))",
      ]),
    );
    assert.equal(
      report.emojiFont.sha256,
      "72a635cb3d2f3524c51620cdde406b217204e8a6a06c6a096ff8ed4b5fd6e27b",
    );
    assert.equal(
      report.emojiFont.licenseSha256,
      "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2",
    );
    report.versions = {
      chromium: docker([
        "exec",
        executor,
        "/opt/chromium/chrome-headless-shell-linux64/chrome-headless-shell",
        "--version",
      ]).trim(),
      ffmpeg: docker(["exec", coordinator, "ffmpeg", "-version"]).split("\n")[0],
      ffprobe: docker(["exec", coordinator, "ffprobe", "-version"]).split("\n")[0],
      node: docker(["exec", coordinator, "node", "--version"]).trim(),
      remotion: docker([
        "exec",
        coordinator,
        "node",
        "-p",
        "require('remotion/package.json').version",
      ]).trim(),
      react: docker([
        "exec",
        coordinator,
        "node",
        "-p",
        "require('react/package.json').version",
      ]).trim(),
    };
    assert.match(report.versions.chromium, /157\.0\.8080\.0/);
    report.security = {
      chromiumNoSandbox: browsers.some((p) => p.argv.includes("--no-sandbox")),
      chromiumDisableSetuidSandbox: browsers.some((p) =>
        p.argv.includes("--disable-setuid-sandbox"),
      ),
      expat: JSON.parse(expatVersion),
      missingControlsRejected,
      networkEgressRejected: true,
      productionUid: 10001,
      coordinatorIdentity,
      noHostBindMounts: true,
      seccomp,
    };
    // Independent process-identity proof after cancellation, in the browser's PID namespace.
    const check = `const fs=require('node:fs');const ids=${JSON.stringify([...report.cancellationProcesses, ...report.timeoutProcesses])};for(const p of ids){try{const f=fs.readFileSync('/proc/'+p.pid+'/stat','utf8').split(') ')[1].split(' ');if(f[19]===p.start)throw new Error('Browser/renderer PID survives cancellation');}catch(e){if(e.code!=='ENOENT'&&e.code!=='ESRCH')throw e;}}if(fs.readdirSync('/tmp').some(x=>x.startsWith('render-')))throw new Error('Temporary workspace leaked');`;
    docker(["exec", executor, "node", "-e", check]);
    const dir = root + ".local/render-batch";
    await mkdir(dir, { recursive: true });
    const object = await s3.send(
      new GetObjectCommand({ Bucket: "editagent", Key: report.outputKey }),
    );
    await writeFile(dir + "/fixture.mp4", await object.Body.transformToByteArray());
    const probe = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_format", "-show_streams", "-of", "json", dir + "/fixture.mp4"],
        { encoding: "utf8" },
      ),
    );
    const video = probe.streams.find((x) => x.codec_type === "video");
    assert.equal(video.width, 320);
    assert.equal(video.height, 180);
    assert.equal(video.avg_frame_rate, "30/1");
    assert.ok(Math.abs(Number(probe.format.duration) - 5) <= 1 / 60);
    assert.equal(video.codec_name, "h264");
    // A decodable H.264 file in the wrong container must never pass the MP4 contract.
    const wrongContainer = dir + "/wrong-container.mkv";
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      dir + "/fixture.mp4",
      "-c",
      "copy",
      "-f",
      "matroska",
      wrongContainer,
    ]);
    // docker cp cannot write through a read-only root even when /tmp is tmpfs.
    // Stream the test bytes to the existing non-root process instead; keep all
    // production filesystem restrictions in force.
    execFileSync(
      "docker",
      [
        "exec",
        "-i",
        coordinator,
        "node",
        "-e",
        "require('node:fs').writeFileSync('/tmp/wrong-container.mkv',require('node:fs').readFileSync(0),{flag:'wx',mode:0o600})",
      ],
      { input: await readFile(wrongContainer) },
    );
    const wrongContainerResult = { outcome: "failed", exit: null };
    try {
      docker([
        "exec",
        coordinator,
        "node",
        "-e",
        `const fs=require('node:fs/promises');const assert=require('node:assert/strict');const {validateOutput}=require('./dist/infrastructure/probe-output.js');const catalog=require('./dist/bundle/catalog.json');(async()=>{try{await assert.rejects(validateOutput('/tmp/wrong-container.mkv',{schemaVersion:1,renderVersion:catalog.renderVersion,compositionId:'FixtureV1',correlationId:'container-negative',width:320,height:180,frameRate:{numerator:30,denominator:1},durationInFrames:150,props:{title:'Container test',background:'#000000'}}));}finally{await fs.rm('/tmp/wrong-container.mkv',{force:true});}})().catch(()=>process.exitCode=1);`,
      ]);
      Object.assign(wrongContainerResult, { outcome: "passed", exit: 0 });
    } catch (error) {
      wrongContainerResult.exit = error?.status ?? null;
      throw error;
    } finally {
      recordMemory("wrong-container", wrongContainerResult);
    }
    report.wrongContainerRejected = true;
    assertCoordinatorMemory(coordinatorMemory);
    report.ffprobe = {
      duration: probe.format.duration,
      width: video.width,
      height: video.height,
      fps: video.avg_frame_rate,
      codec: video.codec_name,
      pixelFormat: video.pix_fmt,
    };
    // The report file is not a CI artifact; keep this evidence readable in the job log.
    console.log(
      "SECCOMP_EVIDENCE " + JSON.stringify({ ...seccomp, fiveSecondRender: report.ffprobe }),
    );
    report.container = {
      uid: inspect.Config.User,
      network: "none",
      capDrop: inspect.HostConfig.CapDrop,
      memory: inspect.HostConfig.Memory,
      pids: inspect.HostConfig.PidsLimit,
      readOnly: true,
    };
    await writeFile(dir + "/report.json", JSON.stringify(report, null, 2) + "\n");
    console.log("Render integration PASS. Evidence: .local/render-batch/report.json");
  } else {
    assertCoordinatorMemory(coordinatorMemory);
    console.log("Editing integration PASS. Evidence: .local/render-batch/editing-report.json");
  }
  if (process.argv.includes("--graduation-demo")) {
    const renderVersion = docker([
      "exec",
      coordinator,
      "node",
      "-p",
      "require('./dist/bundle/catalog.json').renderVersion",
    ]).trim();
    await runGraduationDemo({
      root,
      services,
      s3,
      network,
      limits,
      docker,
      launch,
      renderVersion,
      codeIdentity: {
        checkoutSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        treeSha: execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim(),
        prHeadSha: process.env.PR_HEAD_SHA ?? null,
      },
      async makeInput(output) {
        const audio = root + "tests/fixtures/asr/en.wav",
          visual = root + "tests/fixtures/media/talking-head.mp4";
        const audioManifest = JSON.parse(
          await readFile(root + "tests/fixtures/asr/manifest.json", "utf8"),
        );
        const mediaManifest = JSON.parse(
          await readFile(root + "tests/fixtures/media/manifest.json", "utf8"),
        );
        assert.equal(
          createHash("sha256")
            .update(await readFile(audio))
            .digest("hex"),
          audioManifest.fixtures.find((x) => x.file === "en.wav").sha256,
        );
        assert.equal(
          createHash("sha256")
            .update(await readFile(visual))
            .digest("hex"),
          mediaManifest.fixtures.find((x) => x.file === "talking-head.mp4").sha256,
        );
        execFileSync(
          "ffmpeg",
          [
            "-v",
            "error",
            "-y",
            "-stream_loop",
            "-1",
            "-i",
            visual,
            "-i",
            audio,
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-t",
            "8",
            "-r",
            "25",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-map_metadata",
            "-1",
            "-movflags",
            "+faststart",
            output,
          ],
          { timeout: 30_000, maxBuffer: 1_048_576 },
        );
      },
      probe(file) {
        const document = JSON.parse(
          execFileSync(
            "ffprobe",
            ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", file],
            { encoding: "utf8", timeout: 30_000, maxBuffer: 1_048_576 },
          ),
        );
        const timing = JSON.parse(
          execFileSync(
            "ffprobe",
            [
              "-v",
              "error",
              "-select_streams",
              "v:0",
              "-show_entries",
              "frame=best_effort_timestamp_time",
              "-of",
              "json",
              file,
            ],
            { encoding: "utf8", timeout: 30_000, maxBuffer: 1_048_576 },
          ),
        );
        return {
          ...document,
          videoFrameTimes: timing.frames.map((frame) => Number(frame.best_effort_timestamp_time)),
        };
      },
    });
  }
} catch (error) {
  for (const name of [executor, coordinator]) {
    try {
      console.error(docker(["logs", "--tail", "20", name]));
    } catch {
      /* startup may not have created it */
    }
  }
  throw error;
} finally {
  await pool.end();
  s3.destroy();
  for (const name of [coordinator, executor])
    try {
      docker(["rm", "-f", name]);
    } catch {
      /* cleanup tolerates already removed test resources */
    }
  for (const name of [work, control])
    try {
      docker(["volume", "rm", name]);
    } catch {
      /* cleanup tolerates already removed test resources */
    }
  await services.close();
  try {
    docker(["network", "rm", network]);
  } catch {
    /* cleanup tolerates a network that was not created */
  }
}
