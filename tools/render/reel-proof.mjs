/** US-321: prompt to Reel on the running production services of the demo. The browser test does the
 * creator's part. This driver adds what no route of the product offers: it binds the cassette to the
 * admitted run, starts the packaged agent worker, and measures the downloaded file by itself. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { Pool } from "pg";
import {
  makePodcastFixture,
  podcastFixture,
  reelCassette,
} from "../../tests/fixtures/podcast/generate.mjs";

/** Longer than the 540 seconds of the test, so that Playwright can report its own timeout. */
const BROWSER_MS = 560_000;
/** Shorter than the test, so that a slow render ends as the RENDER_BUDGET of the run. */
const RENDER_BUDGET_MS = 400_000;
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const sha = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

/** The worker image that the agent loop proof built, with the arguments of that proof. The session
 * reaches it on standard input only. */
function packagedWorker(hostEnv) {
  const name = `reel-replay-${randomBytes(6).toString("hex")}`;
  const environment = {
    NODE_ENV: "test",
    EDITAGENT_RUNTIME: "development",
    EDITAGENT_REPLAY_QUALIFICATION: "isolated-v1",
    EDITAGENT_AGENT_RENDER_BUDGET_MS: String(RENDER_BUDGET_MS),
    DATABASE_URL: hostEnv.DATABASE_URL,
    REDIS_URL: hostEnv.REDIS_URL,
  };
  return {
    command: "docker",
    args: [
      ...["run", "--rm", "-i", "--name", name, "--network", "host", "--read-only"],
      ...["--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--user", "10001:10001"],
      ...["--cpus", "1", "--memory", "256m", "--memory-swap", "256m", "--pids-limit", "128"],
      ...["--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=32m,mode=1777"],
      ...Object.entries(environment).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
      ...["--entrypoint", "node", "editagent-agent-qualification:test"],
      "dist/qualification-entry.js",
    ],
    close() {
      try {
        execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
      } catch {
        /* already removed */
      }
    },
  };
}

/** Rows of 24-bit pixels of one frame. */
const frame = (file, seconds, { width, height }) =>
  execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1"],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    ],
    { maxBuffer: width * height * 3 + 1, timeout: 30_000 },
  );
/** The box around every pixel as bright as caption text, which nothing in the source picture is. */
function brightBox(pixels, width) {
  const box = { count: 0, left: Infinity, right: -1, top: Infinity, bottom: -1 };
  for (let at = 0; at < pixels.length; at += 3)
    if (pixels[at] > 200 && pixels[at + 1] > 200) {
      const x = (at / 3) % width,
        y = Math.floor(at / 3 / width);
      box.count++;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
  return box;
}

const RATE = 8000;
const samples = (file, startUs, lengthUs) => {
  const pcm = execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE)],
      ...["-af", `atrim=start=${startUs / 1e6}:duration=${lengthUs / 1e6}`, "-f", "f32le", "-"],
    ],
    { maxBuffer: 16_777_216, timeout: 60_000 },
  );
  return new Float32Array(new Uint8Array(pcm).buffer);
};
/** Best correlation of the two sounds within 30 ms: 1 for the same sound, near 0 for another one. */
function likeness(a, b) {
  const reach = Math.round(RATE * 0.03);
  let best = 0;
  for (let lag = -reach; lag <= reach; lag++) {
    let ab = 0,
      aa = 0,
      bb = 0;
    for (let i = reach; i < Math.min(a.length, b.length) - reach; i++) {
      const x = a[i],
        y = b[i + lag];
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
    best = Math.max(best, ab / Math.sqrt(aa * bb || 1));
  }
  return best;
}
/** EBU R128 of the whole file, measured apart from the render worker. */
function loudness(file) {
  const text = execFileSync(
    "sh",
    ["-c", 'ffmpeg -nostats -hide_banner -i "$0" -vn -af ebur128=peak=true -f null - 2>&1', file],
    { encoding: "utf8", maxBuffer: 16_777_216, timeout: 60_000 },
  );
  const summary = text.slice(text.lastIndexOf("Summary:"));
  return {
    integratedLufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]),
    truePeakDbtp: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1]),
  };
}

/** What the downloaded file itself shows, without the product: format, sound, captions, loudness. */
export async function verifyReel({
  file,
  source,
  timeline,
  result,
  preset,
  captionStyle,
  targetSeconds,
  probe,
  enter,
}) {
  enter("independent-media-verification");
  const media = probe(file),
    video = media.streams.find((s) => s.codec_type === "video"),
    audio = media.streams.find((s) => s.codec_type === "audio");
  assert.equal(result.sourceSha256, await sha(source));
  assert.equal(result.exportSha256, await sha(file));
  assert.deepEqual([video.codec_name, audio?.codec_name], ["h264", "aac"]);
  assert.deepEqual([video.width, video.height], [preset.width, preset.height]);
  assert.equal(Number(video.nb_read_frames), result.videoFrames);
  assert.ok(Math.abs(Number(media.format.duration) - targetSeconds) <= targetSeconds / 10);
  assert.ok(Number(media.format.duration) <= Number(preset.maxDurationUs) / 1e6);

  enter("independent-selected-sound");
  // The middle of every clip has to sound like the part of the source that the clip names.
  const clips = timeline.tracks.flatMap((track) => track.clips),
    span = 1_000_000;
  const matches = clips.map((clip) => {
    const offset = (Number(clip.outPoint) - Number(clip.inPoint) - span) / 2;
    return likeness(
      samples(source, Number(clip.inPoint) + offset, span),
      samples(file, Number(clip.timelineStartUs) + offset, span),
    );
  });
  result.lowestSoundMatch = Math.min(...matches);
  assert.ok(result.lowestSoundMatch > 0.8);

  enter("independent-burned-in-captions");
  const [caption] = timeline.captionsV1,
    { safeZonePermille: inset, width, height } = preset;
  assert.deepEqual(caption.style, captionStyle);
  // The first word of each clip is on screen, whole and inside the safe zone of the platform.
  const words = caption.blocks.flatMap((block) => block.lines.flat());
  result.captionFrames = 0;
  for (const clip of clips) {
    const word = words.find(
        (w) =>
          Number(w.startUs) >= Number(clip.inPoint) && Number(w.endUs) <= Number(clip.outPoint),
      ),
      middle = (Number(word.startUs) + Number(word.endUs)) / 2,
      at = middle - Number(clip.inPoint) + Number(clip.timelineStartUs),
      box = brightBox(frame(file, at / 1e6, preset), width);
    assert.ok(box.count > 200, "no caption in the picture");
    assert.ok(box.left * 1000 >= width * inset.left && box.top * 1000 >= height * inset.top);
    assert.ok(box.right * 1000 <= width * (1000 - inset.right));
    assert.ok(box.bottom * 1000 <= height * (1000 - inset.bottom));
    result.captionFrames++;
  }

  enter("independent-loudness");
  const target = preset.loudness,
    heard = loudness(file),
    compliant =
      Math.abs(heard.integratedLufs - target.integratedLufs) <= target.toleranceLu &&
      heard.truePeakDbtp <= target.maxTruePeakDbtp,
    // The run says itself when it has no loudness step. From then on the target is a requirement.
    enforced = !result.skippedStages.some((s) => s.stage === "audio");
  result.loudness = { ...heard, target, compliant, enforced };
  assert.ok(heard.integratedLufs > -50, "the reel is silent");
  if (enforced) assert.ok(compliant, "the reel misses the loudness target");
}

export async function runReelProof({
  root,
  hostEnv,
  webUrl,
  launch,
  probe,
  codeIdentity,
  worker = packagedWorker(hostEnv),
}) {
  const privateDir = path.join(root, ".local/reel-private"),
    publicDir = path.join(root, ".local/reel-public"),
    resultFile = path.join(privateDir, "browser-result.json"),
    admissionFile = path.join(privateDir, "admission.json");
  await mkdir(privateDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });
  for (const file of [resultFile, admissionFile]) await rm(file, { force: true });
  const require = createRequire(path.join(root, "apps/api/package.json")),
    core = require("@editagent/agent-core"),
    { platformPresets } = require("@editagent/schemas"),
    { contentHash } = require("@editagent/tool-sdk");
  const pool = new Pool({ connectionString: hostEnv.DATABASE_URL });
  const { configuration, capabilities, reading, scores, id: cassetteId } = reelCassette,
    preset = platformPresets.find((p) => p.id === reading.reply.platform);
  let phase = "fixture",
    result = {},
    agent = "not_started",
    browser,
    child;
  const report = (status, extra = {}) =>
    writeFile(
      path.join(publicDir, "report.json"),
      JSON.stringify({
        ...result,
        ...extra,
        ...codeIdentity,
        status,
        phase,
        agent,
        cassetteId,
        modelEvidence: capabilities.evidence,
        liveProviderQualified: false,
      }) + "\n",
    );

  /** A container ignores the polite signal: its first process has no handler for it. */
  const stopWorker = () => {
    child?.kill("SIGKILL");
    worker.close?.();
  };
  /** Gives the admitted run the wizard's own prompt, then plays the cassette in the worker. */
  async function runAgent({ projectId, runId, prompt, brief }) {
    assert.deepEqual(brief, {
      platform: preset.id,
      aspectRatio: preset.aspect,
      durationSeconds: reading.reply.durationSeconds,
    });
    const { rows } = await pool.query(
        "SELECT user_id FROM project_memberships WHERE project_id=$1 AND role='owner'",
        [projectId],
      ),
      actorId = rows[0].user_id;
    const permit = core.createControlledReplayPermit({
      nodeEnvironment: "test",
      runtime: "development",
      qualification: "isolated-v1",
    });
    await new core.PostgresAgentRuns(pool, permit).enableControlledReplay(
      actorId,
      projectId,
      runId,
      { ...configuration, creator: { ...configuration.creator, request: prompt } },
      contentHash(capabilities),
    );
    const { JwtSessionTokens } = require("./dist/infrastructure/jwt-session-tokens.js"),
      {
        PostgresRefreshSessionRepository,
      } = require("./dist/infrastructure/postgres-identity-repository.js"),
      { issueSessionAccess } = require("./dist/fixtures/access-session.js"),
      session = await issueSessionAccess(
        new JwtSessionTokens(hostEnv.AUTH_JWT_SECRET),
        new PostgresRefreshSessionRepository(pool),
        require("@editagent/domain").userId(actorId),
        BigInt(Date.now()),
      );
    child = spawn(worker.command, worker.args, {
      stdio: ["pipe", "pipe", "pipe"],
      ...(worker.env ? { env: worker.env } : {}),
    });
    let output = "",
      errors = "";
    child.stdout.on("data", (chunk) => (output = (output + chunk).slice(-65_536)));
    child.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-65_536)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({
        mode: "isolated-replay-v1",
        runId,
        projectId,
        actorId,
        apiOrigin: `http://127.0.0.1:${hostEnv.PORT}`,
        accessToken: session.token,
        csrf: randomBytes(16).toString("hex"),
        cassette: { reading, scores },
        capabilities,
      }),
    );
    const code = await new Promise((resolve) => {
      child.once("error", () => resolve(-1));
      child.once("close", resolve);
    });
    // Codes only by design, but still kept out of the public report.
    await writeFile(path.join(privateDir, "worker.log"), errors, { mode: 0o600 });
    if (code !== 0 || JSON.parse(output.trim()).status !== "PASS")
      throw new Error("The packaged agent worker did not complete the run.");
  }
  /** Runs beside the browser test, which waits for the result of the run in the product. */
  async function agentSide() {
    while (!browser.exited()) {
      const admission = await json(admissionFile).catch(() => null);
      if (admission) {
        agent = "failed";
        await runAgent(admission);
        agent = "completed";
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  let failed;
  try {
    const source = path.join(privateDir, podcastFixture.file);
    makePodcastFixture(source);
    phase = "browser";
    browser = launch(
      process.execPath,
      [
        createRequire(path.join(root, "apps/web/package.json")).resolve("@playwright/test/cli"),
        "test",
        "--config",
        "tests/reel-demo.config.ts",
      ],
      {
        cwd: path.join(root, "apps/web"),
        env: {
          ...process.env,
          REEL_DEMO_URL: webUrl,
          REEL_DEMO_API_URL: `http://127.0.0.1:${hostEnv.PORT}`,
        },
        log: path.join(privateDir, "browser.log"),
      },
    );
    const agentDone = agentSide().catch((error) => error);
    /** The end of the agent side, or an error when it takes longer. */
    const agentEnd = async (ms) => {
      let timer;
      const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve(new Error("The agent worker did not end.")), ms);
      });
      const outcome = await Promise.race([agentDone, late]);
      clearTimeout(timer);
      return outcome;
    };
    const code = await browser.wait(BROWSER_MS);
    result = await json(resultFile).catch(() => ({}));
    if (code !== 0 || result.status !== "PASS") {
      if (/^[a-z-]{1,40}$/.test(result.phase ?? "")) phase = `browser-${result.phase}`;
      stopWorker();
      throw new Error("The browser journey did not pass.", { cause: await agentEnd(5_000) });
    }
    phase = "packaged-agent-worker";
    // The product showed the run as completed, so the worker is about to end.
    const outcome = await agentEnd(30_000);
    if (outcome) throw outcome;
    assert.equal(agent, "completed");
    await verifyReel({
      file: path.join(privateDir, "reel-export.mp4"),
      source,
      timeline: await json(path.join(privateDir, "timeline.json")),
      result,
      preset,
      captionStyle: core.shortFormCaptionStyle(preset),
      targetSeconds: reading.reply.durationSeconds,
      probe,
      enter: (next) => (phase = next),
    });
    phase = "complete";
    await report("PASS");
    return result;
  } catch (error) {
    failed = error;
    await writeFile(
      path.join(privateDir, "driver-error.txt"),
      `${error.stack ?? error}\n${error.cause?.stack ?? ""}`,
      { mode: 0o600 },
    );
    await report("FAIL");
  } finally {
    if (browser) await browser.close();
    stopWorker();
    await pool.end();
  }
  throw new Error(`Prompt-to-reel proof failed at ${phase}; private details are not published.`, {
    cause: failed,
  });
}
