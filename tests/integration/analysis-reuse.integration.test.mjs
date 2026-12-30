/** US-423: project-local reuse of analysis results, on real PostgreSQL with a counted worker. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import {
  ACOUSTIC_PARAMETERS,
  PostgresAnalysis,
  analysisConfiguration,
} from "@editagent/analysis-core";
import { createUuidV7, mediaAssetId, projectId, userId } from "../../packages/domain/dist/index.js";
import { PostgresJobRepository } from "../../packages/job-queue/dist/index.js";
import {
  PostgresAudioEvidence,
  PostgresCaptionEvidence,
  analysisEvidenceHash,
} from "../../packages/tool-sdk/dist/index.js";
import { contentHash } from "../../packages/tool-sdk/dist/validation.js";
import { startPostgres } from "./support/containers.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const api = createRequire(path.join(root, "apps/api/package.json"));
const { CompleteMediaUpload } = api("./dist/application/uploads.js");
const { MemoryObjectStorage } = api("./dist/application/memory-object-storage.js");
const { ProjectForbiddenError, ProjectNotFoundError } = api("./dist/application/project-access.js");
const { PostgresMediaAssetRepository } = api("./dist/infrastructure/postgres-media-repository.js");
const { PostgresProjectRepository } = api("./dist/infrastructure/postgres-project-repository.js");
const { PostgresUploadPublication } = api("./dist/infrastructure/postgres-upload-publication.js");
const { PostgresSilenceEdits } = api("./dist/infrastructure/postgres-silence-edits.js");
const { consumeAnalysis } = createRequire(path.join(root, "workers/media-worker/package.json"))(
  "./dist/consume-analysis.js",
);

const migrations = path.join(root, "apps/api/migrations");
const MIGRATION = "0027_analysis_reuse_identity.sql";
const id = () => createUuidV7(Date.now(), randomBytes(10));
const sha = (value) => createHash("sha256").update(value).digest("hex");
const BASE = analysisConfiguration({});
const FFMPEG = { ffmpegVersion: "7.1.1" };
const STREAM = { width: null, height: null, sampleRate: null, channels: null };
const STREAMS = [
  { ...STREAM, codecType: "video", codecName: "h264", width: 160, height: 120 },
  { ...STREAM, codecType: "audio", codecName: "aac", sampleRate: 48000, channels: 1 },
];
/** Footage of these tests has no proxy unless one is derived, so faces take no part. */
const ANALYZERS = ["audio", "speech", "transcript"];
/** Each analyzer's own declared version, changed one at a time. */
const NEW_VERSION = {
  transcript: { asrAlgorithm: "ct2-contextual-v30" },
  audio: { audioVersion: "us204-v2" },
  speech: { vadVersion: "us202-v2" },
};

let service, pool, store, queue;
const enqueued = [];
const migrate = async (accept) => {
  for (const file of (await readdir(migrations)).filter(accept).sort())
    await pool.query(await readFile(path.join(migrations, file), "utf8"));
};

before(
  async () => {
    service = await startPostgres();
    pool = new Pool({ connectionString: service.url });
    store = new PostgresAnalysis(pool);
    queue = {
      enqueue: async (job) => void enqueued.push(job),
      requestCancel: async () => undefined,
    };
    // The new migration must apply on top of every earlier one, with rows in place.
    await migrate((file) => file.endsWith(".sql") && file < MIGRATION);
  },
  { timeout: 660000 },
);
after(async () => {
  await pool?.end();
  await service?.close();
});

async function user() {
  const actor = id();
  await pool.query(
    "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$fixture',0,0)",
    [actor, `${actor}@example.test`],
  );
  return actor;
}
const member = (project, actor, role) =>
  pool.query("INSERT INTO project_memberships VALUES($1,$2,$3,0)", [project, actor, role]);

/** One validated video whose audio derivatives exist, in a project owned by `owner`. */
async function footage({ owner, bytes = randomBytes(32) } = {}) {
  owner ??= await user();
  const project = id();
  await pool.query("INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'Reuse',0,0)", [
    project,
  ]);
  await member(project, owner, "owner");
  const sourceSha = sha(bytes);
  const asset = id();
  const key = `projects/${project}/media/sha256/${sourceSha}`;
  await pool.query(
    `INSERT INTO media_assets(id,project_id,kind,storage_key,display_filename,mime_type,byte_size,
    content_sha256,upload_state,duration,created_at,updated_at,inspection_status,container,video_codec,width,height,
    display_width,display_height,rotation,frame_rate_numerator,frame_rate_denominator,audio_codec,sample_rate,
    audio_channels,frame_rate_mode,validation_status,validation_policy_signature,validation_source_sha256,validation_checked_at,streams)
    VALUES($1,$2,'video',$3,'clip.mp4','video/mp4',$4,$5,'uploaded',8000000,0,0,'completed','mp4','h264',160,120,160,120,
    0,30,1,'aac',48000,1,'constant','validated',$5,$5,0,$6)`,
    [asset, project, key, bytes.length, sourceSha, JSON.stringify(STREAMS)],
  );
  const it = { owner, project, asset, bytes, sha: sourceSha, key };
  await derive(it, "asr");
  await derive(it, "mix");
  const objects = new MemoryObjectStorage("http://localhost:9000");
  await objects.put(key, bytes, "video/mp4", sourceSha);
  const complete = new CompleteMediaUpload(
    new PostgresProjectRepository(pool),
    new PostgresMediaAssetRepository(pool),
    objects,
    { next: () => mediaAssetId(id()) },
    { now: () => BigInt(Date.now()) },
    new PostgresUploadPublication({
      pool,
      jobs: new PostgresJobRepository(pool),
      queue,
      now: () => BigInt(Date.now()),
      newJobId: id,
      newAttemptId: id,
      queueName: "media",
      publish: async () => undefined,
    }),
    store,
  );
  /** The real upload completion: object check, membership, outbox, then the request. */
  it.upload = (actor = owner, change = {}) =>
    complete.execute(
      userId(actor),
      projectId(project),
      {
        filename: "clip.mp4",
        mimeType: "video/mp4",
        byteSize: bytes.length,
        sha256: sourceSha,
        ...change,
      },
      "reuse-test",
    );
  return it;
}
async function derive(it, variant, content = `${it.sha}/${variant}`, createdAt = 1) {
  const [kind, extension, mimeType] =
    variant === "proxy" ? ["proxy", "mp4", "video/mp4"] : ["extracted-audio", "wav", "audio/wav"];
  const signature = sha(`${content}/${createdAt}`);
  await pool.query(
    `INSERT INTO derived_assets(id,media_asset_id,project_id,kind,storage_key,parameter_signature,mime_type,byte_size,
    content_sha256,metadata,created_at,updated_at) VALUES($1,$2,$3,$9,$4,$5,$10,1,$6,$7,$8,$8)`,
    [
      id(),
      it.asset,
      it.project,
      `projects/${it.project}/derived/${it.asset}/${kind}/${signature}/${variant}.${extension}`,
      signature,
      sha(content),
      { variant, parameters: {} },
      createdAt,
      kind,
      mimeType,
    ],
  );
}

/** What the real workers write, built from the immutable intent on the task. */
function receipt(task) {
  const { configuration } = task;
  const provenance = {
    sourceSha256: task.source_sha256,
    inputArtifactId: task.input_artifact_id,
    inputSha256: task.input_sha256,
    configurationSha256: sha("worker parameters"),
  };
  if (task.analyzer === "audio")
    return {
      result: {
        status: "completed",
        data: { silence: [{ startUs: "0", endUs: String(task.generation) }] },
        provenance: {
          ...provenance,
          analyzer: "ffmpeg-audio",
          analyzerVersion: configuration.audioVersion,
          runtime: "ffmpeg",
          runtimeVersion: FFMPEG.ffmpegVersion,
          configurationSha256: sha(JSON.stringify(ACOUSTIC_PARAMETERS)),
        },
      },
      parameters: null,
    };
  if (task.analyzer === "faces") {
    const { version, ...settings } = configuration.faces;
    const boundingBox = { x: 0.1, y: 0.2, width: 0.1, height: 0.2 };
    return {
      result: {
        status: "completed",
        data: {
          tracks: [
            {
              id: "face-1",
              startUs: "0",
              endUs: "200000",
              observations: [{ atUs: "0", boundingBox, confidence: 0.9 }],
            },
          ],
        },
        provenance: {
          ...provenance,
          analyzer: "mediapipe-face-detector",
          analyzerVersion: version,
          runtime: "mediapipe",
          runtimeVersion: "0.10.33",
          model: {
            name: "blaze_face_full_range",
            version: "float16-1",
            sha256: "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b",
          },
        },
      },
      parameters: { deployment: configuration, faces: { ...settings, sampledFrames: 40 } },
    };
  }
  if (task.analyzer === "speech") {
    const model = {
      modelName: "silero-vad",
      modelVersion: "v6-faster-whisper-1.2.1",
      modelSha256: "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2",
    };
    return {
      result: {
        status: "completed",
        data: {
          speech: {
            schemaVersion: 1,
            source: {
              sourceId: task.media_asset_id,
              sourceSha256: task.source_sha256,
              artifactId: task.input_artifact_id,
              audioSha256: task.input_sha256,
              sourceDurationUs: "8000000",
              scopeStartUs: "0",
              scopeEndUs: "8000000",
            },
            speechRegions: [{ startUs: "1000000", endUs: "2000000", confidence: 0.9 }],
            provenance: {
              adapterVersion: "silero-onnx-stream-v1",
              ...model,
              runtime: "onnxruntime",
              runtimeVersion: "1.31.0",
              numpyVersion: "2.4.6",
              normalizedPcmSha256: sha("pcm"),
              configuration: {
                speechThreshold: configuration.vad.speech_threshold,
                negativeThreshold: configuration.vad.negative_threshold,
                minSpeechUs: String(configuration.vad.min_speech_us),
                minSilenceUs: String(configuration.vad.min_silence_us),
                paddingUs: String(configuration.vad.padding_us),
              },
              sampleRate: 16000,
              windowSamples: 512,
              contextSamples: 64,
              threads: 1,
              device: "cpu",
              confidenceAggregation: "sample_weighted_mean_in_padded_region",
            },
          },
        },
        provenance: {
          ...provenance,
          analyzer: "silero-vad",
          analyzerVersion: "silero-onnx-stream-v1",
          runtime: "onnxruntime",
          runtimeVersion: "1.31.0",
          model: { name: model.modelName, version: model.modelVersion, sha256: model.modelSha256 },
        },
      },
      parameters: { deployment: configuration },
    };
  }
  return {
    result: {
      status: "completed",
      data: {
        language: "en",
        languageConfidence: 0.9,
        segments: [
          {
            id: "segment-1",
            text: "hello",
            startUs: "1000000",
            endUs: "2000000",
            words: [{ text: "hello", startUs: "1000000", endUs: "2000000", confidence: 0.9 }],
          },
        ],
        disfluencies: {
          detectorVersion: "us203-v2",
          lexicons: [
            { language: "ar", version: "1.1.0" },
            { language: "en", version: "1.1.0" },
          ],
          spans: [],
        },
      },
      provenance: {
        ...provenance,
        analyzer: "faster-whisper",
        analyzerVersion: "us201-v1",
        runtime: "ctranslate2",
        runtimeVersion: "4.8.2",
        model: {
          name: `faster-whisper-${configuration.asr.model}`,
          version: configuration.modelRevision,
          sha256: sha("bundle"),
        },
      },
    },
    parameters: {
      deployment: configuration,
      asr: {
        ...configuration.asr,
        effectiveDevice: configuration.asr.device,
        effectiveComputeType: configuration.asr.compute_type,
        alignmentAlgorithm: configuration.asrAlgorithm,
        nativeCpuProfile: "onednn-avx2-strict-v4",
        numpyCpuProfile: "numpy-avx2-log-v2",
        numpyVersion: "2.4.6",
      },
    },
  };
}
const start = (job) =>
  pool.query("UPDATE jobs SET status='Running',attempt_count=1 WHERE id=$1", [job]);
const settle = (job, status) =>
  pool.query("UPDATE jobs SET status=$2,failure_reason=$3 WHERE id=$1", [
    job,
    status,
    status === "Failed" ? "Analysis input is invalid." : null,
  ]);
const publish = (job, { result, parameters }) =>
  pool.query(
    "UPDATE analysis_tasks SET result=$2,inference_parameters=$3,result_attempt=1 WHERE job_id=$1",
    [job, result, parameters],
  );

/** Delivers published jobs to a counted worker, as the queues do. Returns what ran. */
async function work({ fail = [], alter = (value) => value } = {}) {
  const ran = [];
  for (let round = 0; round < 3; round++) {
    await store.recover(queue, 100);
    for (const job of enqueued.splice(0)) {
      const task = await store.input(job.id);
      if (!task) {
        await start(job.id);
        await settle(job.id, "Failed");
        continue;
      }
      ran.push(task.analyzer);
      await start(job.id);
      if (fail.includes(task.analyzer)) await settle(job.id, "Failed");
      else {
        await publish(job.id, alter(receipt(task), task));
        await settle(job.id, "Completed");
      }
    }
  }
  return ran.sort();
}
const reconcile = (change = {}, runtime = FFMPEG) =>
  store.reconcile({ ...BASE, ...change }, runtime, 100);
async function analysed(options) {
  const it = await footage(options);
  await store.discover(BASE, 100);
  assert.deepEqual(await work(), ANALYZERS);
  return it;
}
/** Everything a reader or an evidence pin can observe, plus every task and job row. */
async function state(it) {
  const row = (
    await pool.query(
      "SELECT document::text AS text,document,document_sha256,revision,reanalysis_requested_by AS requested FROM media_analyses WHERE media_asset_id=$1",
      [it.asset],
    )
  ).rows[0];
  // Every writer records the pin together with the document.
  assert.equal(row.document_sha256, analysisEvidenceHash(row.document));
  const tasks = (
    await pool.query(
      `SELECT t.job_id,t.analyzer,t.generation::int AS generation,t.identity_sha256,t.initiated_by,t.configuration,t.input_artifact_id,
      t.result::text AS result,j.status FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id
      WHERE t.media_asset_id=$1 ORDER BY t.analyzer,t.generation`,
      [it.asset],
    )
  ).rows;
  return {
    text: row.text,
    pin: row.document_sha256,
    sections: row.document.sections,
    revision: row.revision,
    requested: row.requested,
    tasks,
    generations: tasks.map((task) => `${task.analyzer}:${task.generation}`),
  };
}
const FIRST = ["audio:1", "speech:1", "transcript:1"];

test("0027 applies on 0026 with stored rows; an unproven identity is a miss", async () => {
  const it = await footage();
  // An analysis row and tasks written before the migration, as the previous release did.
  await pool.query(
    `INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4)`,
    [
      it.asset,
      it.project,
      it.sha,
      {
        schemaVersion: "1.2.0",
        mediaAssetId: it.asset,
        source: { sha256: it.sha, durationUs: "8000000" },
        provenance: { producer: "media-analysis", producerVersion: "us210-v1" },
        sections: Object.fromEntries(
          ["metadata", "transcript", "audio", "scenes", "faces", "objects"].map((name) => [
            name,
            { status: "not_available" },
          ]),
        ),
      },
    ],
  );
  for (const analyzer of ANALYZERS) {
    const job = id();
    await pool.query(
      `INSERT INTO jobs(id,queue_name,job_type,idempotency_key,status,subject_kind,subject_id,payload,timeout_ms,
      max_attempts,attempt_count,created_at,updated_at) VALUES($1,$2,$3,$4,'Queued','media-asset',$5,'{}',600000,2,0,0,0)`,
      [job, `media-analysis-v1-${analyzer}`, `analysis.${analyzer}.v1`, job, it.asset],
    );
    await pool.query(
      `INSERT INTO analysis_tasks(job_id,media_asset_id,analyzer,configuration_sha256,generation,input_artifact_id,configuration)
      SELECT $1,$2,$3,$4,1,d.id,$5 FROM derived_assets d WHERE d.media_asset_id=$2 AND d.metadata->>'variant'=$6`,
      [job, it.asset, analyzer, sha("old"), BASE, analyzer === "audio" ? "mix" : "asr"],
    );
  }
  await migrate((file) => file === MIGRATION);
  await migrate((file) => file.endsWith(".sql") && file > MIGRATION);
  assert.deepEqual(await work(), ANALYZERS);
  const legacy = await state(it);
  assert.ok(legacy.tasks.every((task) => task.identity_sha256 === null));
  assert.equal(legacy.sections.transcript.status, "completed");

  await it.upload();
  assert.equal(await reconcile(), 3);
  assert.deepEqual(await work(), ANALYZERS);
  // The rerun recorded identities, so the next request is a full hit.
  await it.upload();
  assert.equal(await reconcile(), 0);
  assert.deepEqual(await work(), []);
});

test("AC1: a second request after a duplicate upload runs nothing and changes nothing", async () => {
  const it = await analysed();
  const stored = await state(it);
  assert.deepEqual(stored.generations, FIRST);
  assert.equal(stored.sections.transcript.status, "completed");
  assert.equal(stored.sections.audio.status, "completed");
  assert.ok(stored.sections.audio.data.speech && stored.sections.audio.data.silence);

  const editor = await user();
  await member(it.project, editor, "editor");
  for (const actor of [it.owner, editor]) {
    assert.equal((await it.upload(actor)).id, it.asset);
    assert.equal((await state(it)).requested, actor);
    assert.equal(await reconcile(), 0);
    assert.deepEqual(await work(), []);
    // Document bytes, revision, caption hash, tasks, receipts and jobs are all identical.
    assert.deepEqual(await state(it), stored);
  }
  // Without a request, a version change alone does not touch stored results.
  assert.equal(await reconcile(NEW_VERSION.audio), 0);
  assert.deepEqual(await state(it), stored);
  // A conflicting duplicate is still refused and asks for nothing.
  await assert.rejects(it.upload(it.owner, { filename: "other.mp4" }), {
    name: "MediaAssetConflict",
  });
  assert.equal((await state(it)).requested, null);
});

for (const analyzer of ANALYZERS)
  test(`AC2: a new ${analyzer} version reruns ${analyzer} once, under concurrent requests`, async () => {
    const it = await analysed();
    const before = await state(it);
    const change = NEW_VERSION[analyzer];
    await Promise.all([it.upload(), it.upload(), it.upload()]);
    const counts = await Promise.all([reconcile(change), reconcile(change), reconcile(change)]);
    assert.equal(
      counts.reduce((a, b) => a + b),
      1,
    );
    // A further request joins the work already in flight.
    await it.upload();
    assert.equal(await reconcile(change), 0);
    const pending = await state(it);
    assert.deepEqual(pending.generations, [...FIRST, `${analyzer}:2`].sort());
    const next = pending.tasks.find((task) => task.generation === 2);
    assert.deepEqual(next.configuration, { ...BASE, ...change });
    assert.equal(next.initiated_by, it.owner);
    // The older success is not shown as current while its replacement is pending.
    const section = analyzer === "transcript" ? "transcript" : "audio";
    const sibling = section === "audio" ? "transcript" : "audio";
    assert.equal(pending.sections[section].status, "not_available");
    assert.deepEqual(pending.sections[sibling], before.sections[sibling]);

    assert.deepEqual(await work(), [analyzer]);
    const done = await state(it);
    assert.equal(done.sections[section].status, "completed");
    assert.deepEqual(done.sections[sibling], before.sections[sibling]);
    const first = (all) => all.tasks.filter((task) => task.generation === 1);
    assert.deepEqual(first(done), first(before));
    if (section === "audio") {
      // The section combines the new receipt with the untouched sibling receipt.
      const latest = (name) =>
        JSON.parse(done.tasks.filter((task) => task.analyzer === name).at(-1).result);
      assert.deepEqual(done.sections.audio, {
        status: "completed",
        data: { ...latest("audio").data, ...latest("speech").data },
        provenance: latest("audio").provenance,
      });
    }
    await it.upload();
    assert.equal(await reconcile(change), 0);
    assert.deepEqual(await work(), []);
    assert.deepEqual(await state(it), done);
  });

test("parameters: only the affected analyzer misses, and key order is irrelevant", async () => {
  const it = await analysed();
  const reversed = Object.fromEntries(
    Object.entries({
      ...BASE,
      asr: Object.fromEntries(Object.entries(BASE.asr).reverse()),
    }).reverse(),
  );
  await it.upload();
  assert.equal(await store.reconcile(reversed, FFMPEG), 0);
  const vad = { vad: { ...BASE.vad, padding_us: 200000 } };
  await it.upload();
  assert.equal(await reconcile(vad), 1);
  assert.deepEqual(await work(), ["speech"]);
  const both = { ...vad, asr: { ...BASE.asr, beam_size: 4 } };
  await it.upload();
  assert.equal(await reconcile(both), 1);
  assert.deepEqual(await work(), ["transcript"]);
  // The coordinator's own FFmpeg changed: the acoustic receipt no longer describes it.
  await it.upload();
  assert.equal(await reconcile(both, { ffmpegVersion: "8.0" }), 1);
  assert.deepEqual(await work(), ["audio"]);
});

test("inputs: identical derivative bytes hit; different bytes rerun only their readers", async () => {
  const it = await analysed();
  await derive(it, "mix", `${it.sha}/mix`, 2);
  await it.upload();
  assert.equal(await reconcile(), 0);
  await derive(it, "asr", "different samples", 3);
  await it.upload();
  assert.equal(await reconcile(), 2);
  assert.deepEqual(await work(), ["speech", "transcript"]);
  const done = await state(it);
  assert.equal(done.sections.audio.status, "completed");
  assert.equal(done.sections.transcript.provenance.inputSha256, sha("different samples"));
});

test("a receipt from another runtime or device is never trusted", async () => {
  const it = await footage();
  await store.discover(BASE, 100);
  await work({
    alter: ({ result, parameters }, task) => {
      if (task.analyzer === "transcript") parameters.asr.numpyVersion = "2.4.5";
      if (task.analyzer === "speech") result.provenance.runtimeVersion = "1.30.0";
      return { result, parameters };
    },
  });
  await it.upload();
  assert.equal(await reconcile(), 2);
  assert.deepEqual(await work(), ["speech", "transcript"]);

  // Whether CUDA fell back is known only to the worker, so it cannot be a hit...
  const cuda = { asr: { ...BASE.asr, device: "cuda" } };
  await it.upload();
  assert.equal(await reconcile(cuda), 1);
  // ...but identical work already in flight is still shared.
  await it.upload();
  assert.equal(await reconcile(cuda), 0);
  assert.deepEqual(await work(), ["transcript"]);
  await it.upload();
  assert.equal(await reconcile(cuda), 1);
  assert.deepEqual(await work(), ["transcript"]);
});

test("a superseded generation cannot publish, and a failure hides the older success", async () => {
  const it = await analysed();
  await it.upload();
  assert.equal(await reconcile(NEW_VERSION.transcript), 1);
  await store.recover(queue, 100);
  const running = enqueued.splice(0)[0].id;
  const intent = await store.input(running);
  await start(running);
  const newest = { asrAlgorithm: "ct2-contextual-v31" };
  await it.upload();
  assert.equal(await reconcile(newest), 1);
  await assert.rejects(publish(running, receipt(intent)), { code: "23514" });
  await settle(running, "Failed");
  assert.deepEqual(await work({ fail: ["transcript"] }), ["transcript"]);
  const failed = await state(it);
  assert.equal(failed.sections.transcript.status, "failed");
  assert.equal(failed.sections.audio.status, "completed");

  // Re-uploading does not rerun a failure of the current settings. The explicit retry does.
  await it.upload();
  assert.equal(await reconcile(newest), 0);
  assert.deepEqual(await state(it), failed);
  const last = failed.tasks.at(-1);
  await store.retry(it.asset, it.project, "transcript", last.job_id, it.owner);
  assert.deepEqual(await work(), ["transcript"]);
  const retried = await state(it);
  assert.equal(retried.tasks.at(-1).identity_sha256, last.identity_sha256);
  assert.equal(retried.sections.transcript.status, "completed");
  await it.upload();
  assert.equal(await reconcile(newest), 0);
  assert.deepEqual(await state(it), retried);
});

/** What captions, ducking and silence edits read with a pin. Each refuses a pin that is not current. */
async function readable(it, pin) {
  const signal = globalThis.AbortSignal.timeout(20000);
  const outcome = async (reading) => {
    try {
      await reading;
      return true;
    } catch (error) {
      assert.equal(error.code, "invalid_subject");
      return false;
    }
  };
  const [captions, ducking, silence] = await Promise.all([
    outcome(new PostgresCaptionEvidence(pool).read(it.project, it.asset, it.sha, pin, signal)),
    outcome(new PostgresAudioEvidence(pool).speech(it.project, it.asset, it.sha, pin, signal)),
    new PostgresSilenceEdits(pool).evidence(it.project, it.asset),
  ]);
  return { captions, ducking, silence: silence.analysisSha256 === pin };
}
const ACCEPTED = { captions: true, ducking: true, silence: true };
const REFUSED = { captions: false, ducking: false, silence: false };
/** One asset whose jobs all run, to finish one at a time. */
async function stepwise() {
  const it = await footage();
  await derive(it, "proxy");
  await store.discover(BASE, 100);
  await store.recover(queue, 100);
  const jobs = Object.fromEntries(
    enqueued.splice(0).map((job) => [job.jobType.split(".")[1], job.id]),
  );
  for (const job of Object.values(jobs)) await start(job);
  return Object.assign(it, {
    jobs,
    finish: async (analyzer, status = "Completed") => {
      const task = await store.input(jobs[analyzer]);
      if (status === "Completed") await publish(task.job_id, receipt(task));
      await settle(task.job_id, status);
      await store.recover(queue, 100);
    },
  });
}

test("US-207: sections are shown as they finish, and faces landing later keep every pin", async () => {
  const it = await stepwise();
  assert.deepEqual(Object.keys(it.jobs).sort(), ["audio", "faces", "speech", "transcript"]);
  for (const analyzer of ANALYZERS) await it.finish(analyzer);
  // Nothing waits for the faces job that is still running.
  const early = await state(it);
  assert.equal(early.sections.transcript.status, "completed");
  assert.equal(early.sections.audio.status, "completed");
  assert.equal(early.sections.faces.status, "not_available");
  assert.deepEqual(await readable(it, early.pin), ACCEPTED);

  // Evidence is read with that pin while the faces result is written, and after it.
  const task = await store.input(it.jobs.faces);
  await publish(task.job_id, receipt(task));
  await settle(task.job_id, "Completed");
  const [reads] = await Promise.all([
    Promise.all(Array.from({ length: 20 }, () => readable(it, early.pin))),
    store.recover(queue, 100),
  ]);
  assert.deepEqual(reads, Array(20).fill(ACCEPTED));
  const done = await state(it);
  assert.equal(done.sections.faces.data.tracks[0].id, "face-1");
  assert.equal(done.pin, early.pin);
  assert.ok(done.revision > early.revision);
  assert.deepEqual(await readable(it, early.pin), ACCEPTED);
  // The pin was recorded with the new document: nothing is left for the backfill.
  assert.equal(await store.recordMissingHashes(100), 0);

  // A full hit covers the faces receipt. New face settings rerun faces only.
  await it.upload();
  assert.equal(await reconcile(), 0);
  assert.deepEqual(await state(it), done);
  await it.upload();
  assert.equal(await reconcile({ faces: { ...BASE.faces, samples_per_second: 10 } }), 1);
  const pending = await state(it);
  assert.equal(pending.sections.faces.status, "not_available");
  assert.equal(pending.pin, early.pin);
  assert.deepEqual(await readable(it, early.pin), ACCEPTED);
  assert.deepEqual(await work(), ["faces"]);
  const again = await state(it);
  assert.equal(again.pin, early.pin);
  assert.deepEqual(again.sections.transcript, done.sections.transcript);
  assert.deepEqual(again.sections.audio, done.sections.audio);
});

test("US-207: failed faces and their retry keep every pin", async () => {
  const it = await stepwise();
  for (const analyzer of ANALYZERS) await it.finish(analyzer);
  const { pin } = await state(it);
  await it.finish("faces", "Failed");
  const failed = await state(it);
  assert.equal(failed.sections.faces.status, "failed");
  assert.equal(failed.pin, pin);
  await store.retry(it.asset, it.project, "faces", it.jobs.faces, it.owner);
  assert.equal((await state(it)).pin, pin);
  assert.deepEqual(await readable(it, pin), ACCEPTED);
  assert.deepEqual(await work(), ["faces"]);
  const retried = await state(it);
  assert.equal(retried.sections.faces.status, "completed");
  assert.equal(retried.pin, pin);
  assert.deepEqual(await readable(it, pin), ACCEPTED);
});

for (const analyzer of ANALYZERS)
  test(`US-207: with faces present, a new ${analyzer} result still ends every older pin`, async () => {
    const it = await footage();
    await derive(it, "proxy");
    await store.discover(BASE, 100);
    assert.deepEqual(await work(), ["audio", "faces", "speech", "transcript"]);
    const before = await state(it);
    assert.deepEqual(await readable(it, before.pin), ACCEPTED);
    await it.upload();
    // Faces rerun in the same request, so their own change cannot hide the other one.
    const change = { ...NEW_VERSION[analyzer], faces: { ...BASE.faces, samples_per_second: 10 } };
    assert.equal(await reconcile(change), 2);
    assert.deepEqual(await readable(it, before.pin), REFUSED);
    // The same sections would have the same pin again, so the new result says something else.
    const alter = (value) => {
      const { data } = value.result;
      if (analyzer === "transcript") data.languageConfidence = 0.8;
      if (analyzer === "speech") data.speech.speechRegions[0].confidence = 0.8;
      return value;
    };
    assert.deepEqual(
      await work({ alter: (value, task) => (task.analyzer === analyzer ? alter(value) : value) }),
      [analyzer, "faces"].sort(),
    );
    const after = await state(it);
    assert.notEqual(after.pin, before.pin);
    assert.deepEqual(await readable(it, before.pin), REFUSED);
    assert.deepEqual(await readable(it, after.pin), ACCEPTED);
  });

// 1.0.0 is not here: its sound section has no speech, which two of the readers need.
for (const schemaVersion of ["1.1.0", "1.2.0", "1.3.0"])
  test(`US-207: first faces on a ${schemaVersion} analysis keep the pins taken before them`, async () => {
    const it = await analysed();
    const document = JSON.parse((await state(it)).text);
    if (schemaVersion !== "1.3.0") delete document.sections.transcript.data.disfluencies;
    // As the release without faces left it: its pin was the hash of the whole document.
    const pin = contentHash({ ...document, schemaVersion });
    if (schemaVersion === "1.3.0") assert.equal((await state(it)).pin, pin);
    else {
      await pool.query(
        "UPDATE media_analyses SET document=$2,document_sha256=NULL WHERE media_asset_id=$1",
        [it.asset, { ...document, schemaVersion }],
      );
      assert.equal(await store.recordMissingHashes(100), 1);
    }
    assert.deepEqual(await readable(it, pin), ACCEPTED);

    await derive(it, "proxy");
    assert.deepEqual((await state(it)).generations, FIRST);
    await it.upload();
    assert.equal(await reconcile(), 1);
    assert.deepEqual(await readable(it, pin), ACCEPTED);
    assert.deepEqual(await work(), ["faces"]);
    const done = await state(it);
    assert.equal(done.sections.faces.status, "completed");
    assert.equal(done.pin, pin);
    assert.equal(JSON.parse(done.text).schemaVersion, schemaVersion);
    assert.deepEqual(await readable(it, pin), ACCEPTED);
  });

test("a queue that never answers costs one timeout, however many tasks wait", async () => {
  const it = await footage();
  await derive(it, "proxy");
  assert.equal(await store.discover(BASE, 100), 1);
  const asked = [];
  const silent = {
    enqueue: (job) => {
      asked.push(job.jobType);
      return new Promise(() => undefined);
    },
    requestCancel: async () => undefined,
  };
  const started = Date.now();
  await store.recover(silent, 100);
  const elapsed = Date.now() - started;
  assert.equal(asked.length, 4);
  // Each call has two seconds. One after another they took eight, the limit of the paused-Redis check.
  assert.ok(elapsed < 4000, `${elapsed} ms`);
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM analysis_tasks WHERE media_asset_id=$1 AND NOT published",
    [it.asset],
  );
  assert.equal(rows[0].n, 4);
  // Nothing counts as published, so the tasks are offered again when their claim ends.
  await pool.query(
    "UPDATE analysis_tasks SET publication_lease_until_ms=0 WHERE media_asset_id=$1",
    [it.asset],
  );
  assert.deepEqual(await work(), ["audio", "faces", "speech", "transcript"]);
});

test("US-207: a video without sound waits for its proxy or for the end of its derivation", async () => {
  const silent = async () => {
    const it = await footage();
    await pool.query(
      "UPDATE media_assets SET audio_codec=NULL,sample_rate=NULL,audio_channels=NULL WHERE id=$1",
      [it.asset],
    );
    return it;
  };
  const [ready, broken] = [await silent(), await silent()];
  assert.equal(await store.discover(BASE, 100), 0);
  await derive(ready, "proxy");
  const job = id();
  await pool.query(
    `INSERT INTO jobs(id,queue_name,job_type,idempotency_key,status,subject_kind,subject_id,payload,timeout_ms,
    max_attempts,attempt_count,created_at,updated_at) VALUES($1,'media','media.derive',$2,'Failed','media-asset',$3,'{}',1,1,1,0,0)`,
    [job, `media.derive.${broken.project}.${broken.asset}.us128-v1`, broken.asset],
  );
  assert.equal(await store.discover(BASE, 100), 2);
  assert.deepEqual(await work(), ["faces"]);
  assert.deepEqual((await state(ready)).generations, ["faces:1"]);
  assert.deepEqual((await state(broken)).generations, []);
  assert.equal((await state(broken)).sections.faces.status, "not_available");
});

test("the stored identity is immutable and well formed", async () => {
  const it = await analysed();
  const [task] = (await state(it)).tasks;
  for (const value of [null, sha("forged")])
    await assert.rejects(
      pool.query("UPDATE analysis_tasks SET identity_sha256=$2 WHERE job_id=$1", [
        task.job_id,
        value,
      ]),
      { code: "23514", message: "Analysis intent is immutable" },
    );
});

test("another project analyses the same bytes cold, even for the same owner", async () => {
  const it = await analysed();
  const stored = await state(it);
  const other = await footage({ owner: it.owner, bytes: it.bytes });
  assert.equal(other.sha, it.sha);
  await store.discover(BASE, 100);
  assert.deepEqual(await work(), ANALYZERS);
  const copy = await state(other);
  for (const { identity_sha256 } of copy.tasks)
    assert.ok(stored.tasks.every((task) => task.identity_sha256 !== identity_sha256));
  const foreign = [it.asset, it.project, ...stored.tasks.map((task) => task.input_artifact_id)];
  for (const value of foreign) assert.ok(!JSON.stringify(copy).includes(value));
  // Naming the asset through the wrong project requests nothing.
  await store.requestReanalysis(it.asset, other.project, it.owner);
  assert.deepEqual(await state(it), stored);
});

test("non-members, viewers and revoked members cannot cause reanalysis", async () => {
  const it = await analysed();
  const stored = await state(it);
  const [stranger, viewer, editor] = [await user(), await user(), await user()];
  await member(it.project, viewer, "viewer");
  await member(it.project, editor, "editor");
  await assert.rejects(it.upload(stranger), ProjectNotFoundError);
  await assert.rejects(it.upload(viewer), ProjectForbiddenError);
  for (const actor of [stranger, viewer])
    await store.requestReanalysis(it.asset, it.project, actor);
  assert.deepEqual(await state(it), stored);
  // Membership is checked again when the request is answered.
  await it.upload(editor);
  await pool.query("DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2", [
    it.project,
    editor,
  ]);
  assert.equal(await reconcile(NEW_VERSION.audio), 0);
  assert.deepEqual(await state(it), stored);
});

test("a soft-deleted project is neither reused nor reanalysed, nor can it publish", async () => {
  const it = await analysed();
  await it.upload();
  assert.equal(await reconcile(NEW_VERSION.audio), 1);
  await store.recover(queue, 100);
  const job = enqueued.splice(0)[0].id;
  const intent = await store.input(job);
  await start(job);
  await it.upload();
  await pool.query("UPDATE projects SET deleted_at=1,updated_at=1 WHERE id=$1", [it.project]);
  const stored = await state(it);
  assert.equal(await reconcile(NEW_VERSION.speech), 0);
  await store.requestReanalysis(it.asset, it.project, it.owner);
  assert.deepEqual(await state(it), stored);
  assert.equal(await store.input(job), null);
  await assert.rejects(publish(job, receipt(intent)));
  await assert.rejects(it.upload(), ProjectNotFoundError);
});

test("erasing dependent rows first leaves no identity behind and the next analysis is cold", async () => {
  const it = await analysed();
  const jobs = (await state(it)).tasks.map((task) => task.job_id);
  await it.upload();
  await pool.query("DELETE FROM analysis_tasks WHERE media_asset_id=$1", [it.asset]);
  await pool.query("DELETE FROM jobs WHERE id=ANY($1)", [jobs]);
  await pool.query("DELETE FROM media_analyses WHERE media_asset_id=$1", [it.asset]);
  await store.discover(BASE, 100);
  assert.deepEqual(await work(), ANALYZERS);
  assert.deepEqual((await state(it)).generations, FIRST);
});

test("the recorded document hash belongs to the exact stored document", async () => {
  const it = await analysed();
  const { pin } = await state(it);
  const row = async () =>
    (
      await pool.query(
        "SELECT document,document_sha256 AS pin,document_text_sha256 AS text FROM media_analyses WHERE media_asset_id=$1",
        [it.asset],
      )
    ).rows[0];
  const set = (columns, ...values) =>
    pool.query(`UPDATE media_analyses SET ${columns} WHERE media_asset_id=$1`, [
      it.asset,
      ...values,
    ]);
  const evidence = new PostgresCaptionEvidence(pool);
  const current = () =>
    evidence.current(it.project, it.asset, globalThis.AbortSignal.timeout(5000));
  const read = (documentSha, source = it.sha) =>
    evidence.read(it.project, it.asset, source, documentSha, globalThis.AbortSignal.timeout(5000));
  const audio = new PostgresAudioEvidence(pool);
  const speech = (documentSha) =>
    audio.speech(it.project, it.asset, it.sha, documentSha, globalThis.AbortSignal.timeout(5000));
  const heard = {
    durationUs: "8000000",
    regions: [{ startUs: "1000000", endUs: "2000000" }],
  };
  const first = await row();
  // Numbers that PostgreSQL prints in another form than JavaScript does.
  const other = globalThis.structuredClone(first.document);
  other.sections.transcript.data.segments[0].words[0].confidence = 1.5e-7;
  other.sections.transcript.data.languageConfidence = 0.1 + 0.2;
  const otherPin = contentHash(other);
  assert.equal(first.pin, pin);
  assert.equal((await current()).documentSha256, pin);
  assert.equal((await read(pin)).words.length, 1);
  await assert.rejects(read(pin, sha("x")), { code: "invalid_subject" });
  assert.deepEqual(await speech(pin), heard);

  // One document has one hash, and the text hash is never the caller's.
  await assert.rejects(set("document_sha256=$2", sha("x")), { code: "23514" });
  await assert.rejects(set("document_sha256=NULL"), { code: "23514" });
  await set("document_text_sha256=$2", sha("x"));
  assert.deepEqual(await row(), first);

  // A new document drops the old hash, also when the writer repeats it.
  for (const write of [
    () => set("document=$2", other),
    () => set("document=$2,document_sha256=$3", other, pin),
  ]) {
    await set("document=$2,document_sha256=$3", first.document, pin);
    assert.deepEqual(await row(), first);
    await write();
    assert.deepEqual(await row(), { document: other, pin: null, text: null });
    assert.equal((await current()).documentSha256, otherPin);
    assert.deepEqual(await speech(otherPin), heard);
    // The media worker records what is missing, once.
    assert.equal(await store.recordMissingHashes(100), 1);
    assert.equal(await store.recordMissingHashes(100), 0);
    assert.equal((await row()).pin, otherPin);
    assert.equal((await current()).documentSha256, otherPin);
  }

  // Bytes changed behind the trigger: the recorded hashes stay and no longer count.
  await set("document=$2,document_sha256=$3", first.document, pin);
  await pool.query("ALTER TABLE media_analyses DISABLE TRIGGER media_analysis_hash_fence");
  try {
    await set("document=$2", other);
  } finally {
    await pool.query("ALTER TABLE media_analyses ENABLE TRIGGER media_analysis_hash_fence");
  }
  // A later write that leaves the document as it is does not renew them either.
  await set("document=document,revision=revision+1");
  assert.deepEqual(await row(), { ...first, document: other });
  assert.equal((await current()).documentSha256, otherPin);
  await assert.rejects(read(pin), { code: "invalid_subject" });
  assert.deepEqual(await speech(otherPin), heard);
  await assert.rejects(speech(pin), { code: "invalid_subject" });
});

test("the media worker answers requests with its own settings and FFmpeg version", async () => {
  const it = await footage();
  await store.discover(BASE, 100);
  await work({
    alter: ({ result, parameters }, task) => {
      if (task.analyzer === "audio") result.provenance.runtimeVersion = "0.0.0-other";
      return { result, parameters };
    },
  });
  await it.upload();
  const stop = new globalThis.AbortController();
  const consuming = consumeAnalysis(pool, queue, "media", stop.signal, BASE, "ffmpeg");
  try {
    const deadline = Date.now() + 30000;
    while ((await state(it)).requested !== null) {
      assert.ok(Date.now() < deadline, "The request was not answered");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    stop.abort();
    await consuming;
  }
  assert.deepEqual((await state(it)).generations, [
    "audio:1",
    "audio:2",
    "speech:1",
    "transcript:1",
  ]);
});
