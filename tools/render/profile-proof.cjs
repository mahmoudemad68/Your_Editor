// US-315: real queue, S3 and executor renders of one reel in both profiles, and a refused output.
// US-310: the same path renders a landscape source as 9:16, following a subject track and without one.
// US-311: and with a zoom on that crop, a caption in a project font and a ducked mix in one job.
// US-314: and it renders real speech to a loudness target, alone and over looped music.
// US-407: captions in a registered project font, fetched by signed URL, with an Arabic fallback.
// The ducked mix also draws such a caption, so one job has staged fonts and a soundtrack.
// US-425: and timed word captions, so that every registered component has a reference frame.
// US-402: and every component of the motion graphics pack, in both shapes and both languages.
const { AbortSignal, structuredClone } = globalThis;
const assert = require("node:assert/strict"),
  console = require("node:console"),
  fs = require("node:fs/promises"),
  process = require("node:process");
const { randomBytes } = require("node:crypto");
const { Pool } = require("pg");
const {
  AddMusic,
  AddZoom,
  DEFAULT_CAPTION_STYLE,
  ReframeTimeline,
  SetFontRole,
  Timeline,
  applyCommand,
  createUuidV7,
  fontStorageKey,
  instant,
  parseSubjectTrack,
  planMusicClips,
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
  { SelectingRenderStrategy, renderEngine } = require("./dist/application/strategy-selection.js"),
  { RenderJobSupervisor } = require("./dist/infrastructure/render-supervisor.js"),
  { PostgresRenderAssetResolver } = require("./dist/infrastructure/asset-resolver.js"),
  { PostgresRenderValidation } = require("./dist/infrastructure/render-validation.js"),
  { outputKey } = require("./dist/infrastructure/contract.js");
const { RenderFonts, signedGets } = require("./dist/infrastructure/font-staging.js");
const { BUNDLED_FONTS, readBundledFont } = require("@editagent/font-core");
const { builtinComponents } = require("@editagent/components");
const { HeadObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");

async function main() {
  const c = loadRenderWorkerConfig(),
    project = process.env.EDITAGENT_PROOF_PROJECT,
    { reel, proxySha256, mislabelled, landscape, voices, music, arabicSamples } = JSON.parse(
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
        new RemotionRenderStrategy(
          objects,
          600000,
          resolver,
          new RenderFonts(pool, signedGets(s3, c.objectStorage.bucket)),
        ),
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
    // An English-only font of the project. Its bytes are Inter, so its render has a known twin.
    const inter = BUNDLED_FONTS.find((font) => font.id === "inter"),
      projectFont = newId(),
      fontKey = fontStorageKey(projectId(project), inter.sha256, "ttf"),
      now = Date.now();
    await s3.send(
      new PutObjectCommand({
        Bucket: c.objectStorage.bucket,
        Key: fontKey,
        Body: await readBundledFont(inter),
      }),
    );
    await pool.query(
      `INSERT INTO fonts(id,project_id,display_filename,source_format,source_sha256,format,
        content_sha256,byte_size,storage_key,family,weights,styles,scripts,variable,tags,validator,
        created_at,updated_at)
      VALUES($1,$2,'proof.ttf','ttf',$3,'ttf',$3,$4,$5,'Proof',$6,$7,$8,true,'{}','proof',$9,$9)`,
      [
        projectFont,
        project,
        inter.sha256,
        inter.byteSize,
        fontKey,
        inter.metadata.weights,
        inter.metadata.styles,
        inter.metadata.scripts,
        now,
      ],
    );
    const loudness = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
    /** The music bed under the whole timeline, ducked under the given voices. */
    const withMusic = (before, speaking, separationDb) =>
      applyCommand(
        before,
        AddMusic(newId(), before.id, {
          source: { id: music.id, kind: "video", durationUs: music.durationUs },
          clips: planMusicClips({
            sourceStartUs: 0n,
            sourceEndUs: BigInt(music.durationUs),
            startUs: 0n,
            endUs: before.composition.durationUs,
            loop: true,
            frameRate: before.composition.frameRate,
            identify: newId,
          }),
          mix: {
            schemaVersion: "1.0.0",
            voiceGainDb: 0,
            music: {
              trackId: newId(),
              gainDb: 0,
              fadeInUs: "200000",
              fadeOutUs: "1000000",
              ducking: separationDb && {
                separationDb,
                attackUs: "100000",
                releaseUs: "300000",
                speech: speaking.map((voice) => ({
                  assetId: voice.id,
                  sourceSha256: voice.sha256,
                  documentSha256: "d".repeat(64),
                  regions: voice.speech.map(([from, to]) => ({
                    startUs: String(from * 1000),
                    endUs: String(to * 1000),
                  })),
                })),
              },
            },
          },
        }),
      ).timeline;
    const withFont = (before) =>
      applyCommand(
        before,
        SetFontRole(newId(), before.id, { role: "captions", fontId: projectFont }),
      ).timeline;
    const tracked = [Number(landscape.durationUs), parseSubjectTrack(landscape.track)];
    for (const [label, us, track, zoomed] of [
      ["reframe-tracked", ...tracked, false],
      ["reframe-blurred", 1000000, null, false],
      ["zoom-tracked", ...tracked, true],
    ]) {
      // US-311 with US-314 and US-407: the zoomed render also has a caption in the project font and
      // music that is ducked under a voice. The caption is too dark to pass for the subject.
      const input = timeline(landscape, us, zoomed ? "Hello مرحبا" : null),
        [voice] = voices,
        snapshot = input.props.timeline;
      Object.assign(snapshot.composition, { width: 1920, height: 1080 });
      if (zoomed) {
        input.props.captionStyle.color = "#808080";
        const speech = newId(),
          [clip] = snapshot.tracks[0].clips;
        // Only the voice is heard, not the tone of the picture.
        for (const picture of snapshot.tracks[0].clips) picture.volumeDb = -60;
        snapshot.sources.push({ id: voice.id, kind: "video", durationUs: voice.durationUs });
        snapshot.tracks.push({
          id: speech,
          timelineId: snapshot.id,
          kind: "audio",
          clips: [
            {
              ...clip,
              id: newId(),
              trackId: speech,
              kind: "audio",
              sourceId: voice.id,
              outPoint: String(us),
              volumeDb: 0,
            },
          ],
          transitions: [],
        });
      }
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
        after = withFont(withMusic(after, [voice], 12));
      }
      input.props.timeline = after.toSnapshot();
      const result = await run({ ...input, profile: "final", ...(zoomed ? { loudness } : {}) });
      assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
      assert.deepEqual([result.proof.width, result.proof.height], [1080, 1920], label);
      artifacts.push({
        label,
        key: result.key,
        width: 1080,
        height: 1920,
        seconds: us / 1e6,
        wallMs: result.wallMs,
        ...(zoom
          ? {
              zoom,
              mix: {
                voices: [
                  {
                    at: 0,
                    speech: voice.speech
                      .filter(([from]) => from < us / 1000)
                      .map(([from, to]) => [from, Math.min(to, us / 1000)]),
                  },
                ],
                loudness,
                separationDb: 12,
                music: true,
              },
            }
          : {}),
      });
    }
    const captioned = (text, captions) => {
      const input = timeline(reel, 1000000, text);
      if (captions) input.props.timeline.fontRolesV1 = { captions };
      return { ...input, profile: "preview" };
    };
    for (const [label, font] of [
      ["fonts-project", projectFont],
      ["fonts-inter", "inter"],
      ["fonts-installed", null],
    ]) {
      const result = await run(captioned("Hello مرحبا", font));
      assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
      artifacts.push({
        label,
        key: result.key,
        width: 540,
        height: 960,
        seconds: 1,
        wallMs: result.wallMs,
      });
    }
    // A Latin letter that no font has, and a font that this project does not have.
    for (const [text, font, reason] of [
      ["\u1d6f", "inter", "render_text_glyphs_missing"],
      ["Hello", newId(), "Render font is unavailable."],
    ]) {
      const result = await run(captioned(text, font));
      assert.deepEqual(
        [result.job.status, result.job.failureReason, result.job.attemptCount],
        ["Failed", reason, 1],
      );
    }
    const mixSeconds = voices.reduce((sum, voice) => sum + voice.seconds, 0),
      durationUs = String(mixSeconds * 1000000);
    for (const [label, engine, separationDb] of [
      ["mix-voice", "ffmpeg", null],
      // The smallest separation that the story allows is the hardest one to keep.
      ["mix-ducked", "remotion", 12],
      ["mix-unducked", "remotion", null],
    ]) {
      const fontRole = label === "mix-ducked",
        input = timeline(voices[0], voices[0].seconds * 1000000, fontRole ? "Hello مرحبا" : null),
        { timeline: snapshot } = input.props,
        [track] = snapshot.tracks;
      Object.assign(snapshot.composition, { width: 320, height: 180, durationUs });
      snapshot.sources = voices.map((v) => ({ id: v.id, kind: "video", durationUs: v.durationUs }));
      track.clips = voices.map((voice, i) => ({
        ...track.clips[i],
        sourceId: voice.id,
        inPoint: "0",
        outPoint: voice.durationUs,
        timelineStartUs: String(voice.at * 1000000),
      }));
      if (engine === "remotion") {
        const before = Timeline.restore(snapshot);
        const edited = withMusic(before, voices, separationDb);
        input.props.timeline = (fontRole ? withFont(edited) : edited).toSnapshot();
      }
      assert.equal(renderEngine(input), engine, label);
      const result = await run({ ...input, loudness });
      assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
      artifacts.push({
        label,
        key: result.key,
        width: 320,
        height: 180,
        seconds: mixSeconds,
        wallMs: result.wallMs,
        loudness: measured.get(result.id).loudness,
        mix: { voices, loudness, separationDb, music: engine === "remotion" },
      });
    }
    // Timed words in both directions with an emoji. Outline, shadow and highlight are all visible.
    const worded = timeline(voices[1], 1000000, null),
      word = (text, startMs, endMs) => ({
        text,
        startUs: String(startMs * 1000),
        endUs: String(endMs * 1000),
        confidence: null,
      });
    Object.assign(worded.props.timeline.composition, { width: 640, height: 360 });
    worded.props.timeline.captionsV1 = [
      {
        schemaVersion: "1.0.0",
        id: newId(),
        createdBy: newId(),
        assetId: voices[1].id,
        sourceSha256: voices[1].sha256,
        sourceDurationUs: voices[1].durationUs,
        evidence: { kind: "human-timed", documentSha256: "d".repeat(64), version: "1.0.0" },
        style: {
          ...DEFAULT_CAPTION_STYLE,
          background: "#16324f",
          fontSize: 24,
          outlinePx: 1,
          shadowPx: 2,
        },
        rules: {
          maxCharacters: 20,
          maxLines: 2,
          maxCharactersPerSecond: 30,
          minDurationUs: "500000",
        },
        blocks: [
          {
            startUs: "0",
            endUs: "1000000",
            lines: [
              [word("مرحبا", 0, 200), word("بكم", 300, 450)],
              [word("Hello", 500, 700), word("2026 👋", 800, 1000)],
            ],
          },
        ],
      },
    ];
    const words = await run(worded);
    assert.equal(words.job.status, "Completed", `word-captions: ${words.job.failureReason}`);
    artifacts.push({
      label: "word-captions",
      key: words.key,
      width: 640,
      height: 360,
      seconds: 1,
      wallMs: words.wallMs,
    });
    // Each component of the pack for one second with its own example, and then with an Arabic one.
    for (const [name, looks] of [
      ["animated-text", [{}]],
      ["keyword-pop", [{}]],
      ["lower-third", [{}]],
      ["callout", [{ shape: "arrow" }, { shape: "box" }]],
      ["progress-bar", [{}]],
      ["title-animation", [{}]],
    ]) {
      const { version, preview } = builtinComponents.list().find((c) => c.name === name),
        instances = looks.flatMap((look) =>
          [{}, arabicSamples[name]].map((sample) => ({
            id: newId(),
            name,
            version,
            props: { ...preview.props, ...sample, ...look },
          })),
        );
      for (const [shape, width, height] of [
        ["16x9", 640, 360],
        ["9x16", 360, 640],
      ]) {
        const input = timeline(reel, instances.length * 1000000, null),
          { timeline: snapshot } = input.props,
          [track] = snapshot.tracks,
          label = `motion-${name}-${shape}`;
        // Light text and dark text both show on it.
        input.props.background = "#5c677d";
        Object.assign(snapshot.composition, { width, height });
        snapshot.sources = [];
        snapshot.componentsV1 = instances;
        track.kind = "graphics";
        track.clips = instances.map(({ id }, i) => ({
          ...track.clips[0],
          id: newId(),
          kind: "graphics",
          sourceId: null,
          componentId: id,
          inPoint: "0",
          outPoint: "1000000",
          timelineStartUs: String(i * 1000000),
        }));
        const result = await run(input);
        assert.equal(result.job.status, "Completed", `${label}: ${result.job.failureReason}`);
        artifacts.push({
          label,
          key: result.key,
          width,
          height,
          seconds: instances.length,
          silent: true,
          wallMs: result.wallMs,
        });
      }
    }
    // AC1 of US-315, on complete jobs: queue, staging, render, both validations and upload.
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
