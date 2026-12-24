// US-315: real queue, S3 and executor renders of one reel in both profiles, and a refused output.
// US-310: the same path renders a landscape source as 9:16, following a subject track and without one.
const { AbortSignal, structuredClone } = globalThis;
const assert = require("node:assert/strict"),
  console = require("node:console"),
  fs = require("node:fs/promises"),
  process = require("node:process");
const { randomBytes } = require("node:crypto");
const { Pool } = require("pg");
const {
  AddZoom,
  ReframeTimeline,
  Timeline,
  applyCommand,
  createUuidV7,
  instant,
  parseSubjectTrack,
  planReframe,
  planZoom,
  projectId,
} = require("@editagent/domain");
const {
  BullMqJobQueue,
  PostgresJobRepository,
  RedisJobEventPublisher,
  enqueueJob,
  runNextJob,
} = require("@editagent/job-queue");
const { loadRenderWorkerConfig } = require("./dist/infrastructure/config.js"),
  { createStorage, RenderObjects } = require("./dist/infrastructure/storage.js"),
  { FFmpegRenderStrategy, RemotionRenderStrategy } = require("./dist/infrastructure/strategy.js"),
  { SelectingRenderStrategy } = require("./dist/application/strategy-selection.js"),
  { RenderJobSupervisor } = require("./dist/infrastructure/render-supervisor.js"),
  { PostgresRenderAssetResolver } = require("./dist/infrastructure/asset-resolver.js"),
  { PostgresRenderValidation } = require("./dist/infrastructure/render-validation.js"),
  { outputKey } = require("./dist/infrastructure/contract.js");
const { HeadObjectCommand } = require("@aws-sdk/client-s3");

async function main() {
  const c = loadRenderWorkerConfig(),
    project = process.env.EDITAGENT_PROOF_PROJECT,
    { reel, proxySha256, mislabelled, landscape } = JSON.parse(
      process.env.EDITAGENT_PROFILE_FIXTURES,
    ),
    seconds = Number(reel.durationUs) / 1e6,
    pool = new Pool({ connectionString: c.databaseUrl }),
    s3 = createStorage(c),
    queue = new BullMqJobQueue(c.redisUrl, {
      events: new RedisJobEventPublisher(pool, c.redisUrl),
    }),
    jobs = new PostgresJobRepository(pool),
    newId = () => createUuidV7(Date.now(), randomBytes(10)),
    { renderVersion } = JSON.parse(await fs.readFile("dist/bundle/catalog.json", "utf8")),
    objects = new RenderObjects(s3, c.objectStorage.bucket),
    resolver = new PostgresRenderAssetResolver(pool),
    validation = new PostgresRenderValidation(pool);
  const measured = new Map();
  const deps = {
    jobs,
    queue,
    supervisor: new RenderJobSupervisor(
      new SelectingRenderStrategy(
        new FFmpegRenderStrategy(objects, 600000, resolver),
        new RemotionRenderStrategy(objects, 600000, resolver),
      ),
      async (id, percentage, attempt) =>
        queue.publishProgress(id, { stage: "mix", percentage, attempt }),
      undefined,
      async (envelope, input, artifact) => {
        await validation.record(envelope, input, artifact);
        measured.set(envelope.jobId, artifact);
      },
    ),
    now: () => instant(BigInt(Date.now())),
    newAttemptId: newId,
  };
  const q = "profile-proof-" + randomBytes(6).toString("hex"),
    handler = { modulePath: "registered-renderer", exportName: "render" };
  const timeline = (source, us, caption) => {
    const id = newId(),
      video = newId(),
      captions = newId(),
      half = Math.round(us / 2 / 100000) * 100000;
    const clip = (trackId, kind, start, from, to, text = null) => ({
      id: newId(),
      trackId,
      kind,
      inPoint: String(from),
      outPoint: String(to),
      timelineStartUs: String(start),
      sourceId: kind === "video" ? source.id : null,
      text,
      componentId: null,
      opacity: 1,
      volumeDb: 0,
      effects: [],
    });
    return {
      schemaVersion: 1,
      renderVersion,
      compositionId: "TimelineV1",
      correlationId: "profile-proof",
      props: {
        background: "#000000",
        captionStyle: { color: "#ffffff", background: "#000000", fontSize: 64, direction: "auto" },
        components: [],
        timeline: {
          id,
          projectId: project,
          createdAt: "0",
          composition: {
            width: 1080,
            height: 1920,
            frameRate: { numerator: "30", denominator: "1" },
            durationUs: String(us),
          },
          sources: [{ id: source.id, kind: "video", durationUs: source.durationUs }],
          tracks: [
            {
              id: video,
              timelineId: id,
              kind: "video",
              clips: [clip(video, "video", 0, 0, half), clip(video, "video", half, half, us)],
              transitions: [],
            },
            ...(caption
              ? [
                  {
                    id: captions,
                    timelineId: id,
                    kind: "caption",
                    clips: [clip(captions, "caption", 0, 0, us, caption)],
                    transitions: [],
                  },
                ]
              : []),
          ],
        },
      },
    };
  };
  const run = async (payload) => {
    const id = newId();
    await enqueueJob(deps, {
      id,
      queueName: q,
      jobType: "render.remotion",
      idempotencyKey: "profile-proof:" + id,
      payload,
      subject: { kind: "project", projectId: projectId(project) },
      timeoutMs: 600000,
      maxAttempts: 3,
      backoffBaseMs: 100,
    });
    const started = Date.now();
    await runNextJob(deps, q, handler);
    const job = await jobs.findById(id);
    const proof = (
      await pool.query("SELECT proof FROM render_output_validations WHERE job_id=$1", [id])
    ).rows[0]?.proof;
    return {
      id,
      wallMs: Date.now() - started,
      job,
      proof,
      key: outputKey(renderVersion, project, id),
    };
  };
  try {
    const previewAssets = await resolver.resolve(
      project,
      [{ id: reel.id, kind: "video", durationUs: reel.durationUs }],
      AbortSignal.timeout(5000),
      "preview",
    );
    assert.equal(previewAssets[0].proxy.sha256, proxySha256, "Preview must read the US-128 proxy");
    const artifacts = [],
      wall = {};
    for (const [engine, us, caption] of [
      ["ffmpeg", seconds * 1000000, null],
      // One second shows both sizes, captions and the proxy; browser start-up would hide the ratio.
      ["remotion", 1000000, "Caption مرحبا"],
    ]) {
      const base = timeline(reel, us, caption);
      for (const [profile, width, height] of [
        ["preview", 540, 960],
        ["final", 1080, 1920],
      ]) {
        const result = await run({ ...structuredClone(base), profile });
        const label = `profile-${engine}-${profile}`;
        assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
        assert.deepEqual([result.proof.width, result.proof.height], [width, height], label);
        assert.equal(result.proof.durationUs, String(us));
        assert.equal(result.proof.audioCodec, "aac");
        const { loudness } = measured.get(result.id);
        assert.ok(loudness.truePeakDbtp > -30 && loudness.integratedLufs > -40, label);
        wall[label] = result.wallMs;
        artifacts.push({
          label,
          key: result.key,
          width,
          height,
          seconds: us / 1e6,
          wallMs: result.wallMs,
          loudness,
        });
      }
    }
    const tracked = [Number(landscape.durationUs), parseSubjectTrack(landscape.track)];
    for (const [label, us, track, zoomed] of [
      ["reframe-tracked", ...tracked, false],
      ["reframe-blurred", 1000000, null, false],
      ["zoom-tracked", ...tracked, true],
    ]) {
      const input = timeline(landscape, us, null);
      Object.assign(input.props.timeline.composition, { width: 1920, height: 1080 });
      const before = Timeline.restore(input.props.timeline),
        command = ReframeTimeline(newId(), before.id, {
          aspect: "9:16",
          clips: before.tracks[0].clips.map((clip) => ({
            clipId: clip.id,
            effectId: newId(),
            reframe: planReframe({
              track,
              inPoint: clip.inPoint,
              outPoint: clip.outPoint,
              aspect: "9:16",
              frameRate: before.composition.frameRate,
              noSubject: "blur",
            }),
          })),
        });
      let after = applyCommand(before, command).timeline,
        zoom = null;
      if (zoomed) {
        // The second clip shows the source from its middle on.
        const clip = after.tracks[0].clips[1];
        zoom = planZoom({
          startUs: "1700000",
          endUs: "2700000",
          easeInUs: "300000",
          easeOutUs: "300000",
          easing: "ease-in-out",
          intensity: 1.4,
          track,
          reframe: clip.effects.find((e) => e.reframe).reframe,
          composition: after.composition,
          point: null,
        });
        after = applyCommand(
          after,
          AddZoom(newId(), after.id, { clipId: clip.id, effectId: newId(), zoom }),
        ).timeline;
      }
      input.props.timeline = after.toSnapshot();
      const result = await run({ ...input, profile: "final" });
      assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
      assert.deepEqual([result.proof.width, result.proof.height], [1080, 1920], label);
      artifacts.push({
        label,
        key: result.key,
        width: 1080,
        height: 1920,
        seconds: us / 1e6,
        wallMs: result.wallMs,
        ...(zoom ? { zoom } : {}),
      });
    }
    // AC1, on complete jobs: queue, staging, render, both validations and upload.
    const ffmpegRatio = wall["profile-ffmpeg-final"] / wall["profile-ffmpeg-preview"];
    assert.ok(ffmpegRatio >= 3, `Preview is only ${ffmpegRatio.toFixed(2)}x faster than final`);
    const refused = await run({ ...timeline(mislabelled, 1000000, null), profile: "preview" });
    assert.equal(refused.job.status, "Failed");
    assert.equal(refused.job.failureReason, "render_output_streams_invalid");
    assert.equal(refused.job.attemptCount, 1, "A deterministic refusal must not be retried");
    assert.equal(refused.proof, undefined);
    await assert.rejects(
      s3.send(new HeadObjectCommand({ Bucket: c.objectStorage.bucket, Key: refused.key })),
      (error) => error.$metadata?.httpStatusCode === 404,
    );
    assert.deepEqual(await fs.readdir("/render-work"), []);
    console.log(
      "PROFILE_EVIDENCE " +
        JSON.stringify({ artifacts, ffmpegRatio, refusedReason: refused.job.failureReason }),
    );
  } finally {
    await queue.close(true);
    s3.destroy();
    await pool.end();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
