import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  instant,
  Job,
  jobId,
  MediaAsset,
  mediaAssetId,
  Project,
  projectId,
  userId,
  type JobQueue,
  type JobRepository,
  type JobStatus,
} from "@editagent/domain";
import { parseValidationPolicy } from "@editagent/shared";
import type { Pool } from "pg";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { DerivationRetryConflict } from "./application/inspection-job.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { createApiApplication } from "./create-api-application.js";
import { PostgresInspectionJobs } from "./infrastructure/postgres-inspection-jobs.js";
import { bindActor } from "./presentation/actor.js";

type EnqueueJobInput = Parameters<JobQueue["enqueue"]>[0];
const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1)),
  EDITOR = userId(id(2)),
  VIEWER = userId(id(3)),
  STRANGER = userId(id(4));
const PROJECT = projectId(id(10)),
  OTHER = projectId(id(11));
const NOW = instant(100n);
const SOURCE = mediaAssetId(id(20)),
  UNCHECKED = mediaAssetId(id(21)),
  FOREIGN = mediaAssetId(id(22));

/**
 * The real adapter over an in-memory ledger. The SQL itself (selection order, column list) is
 * covered by inspection-job.integration.test.ts.
 */
function harness() {
  const rows = new Map<string, Job>();
  const queued: EnqueueJobInput[] = [];
  let nextId = 900;
  const jobs = {
    findById: async (key: string) => rows.get(key) ?? null,
    findByIdempotencyKey: async (key: string) =>
      [...rows.values()].find((job) => job.idempotencyKey === key) ?? null,
    async save(job: Job) {
      for (const row of rows.values())
        if (row.id !== job.id && row.idempotencyKey === job.idempotencyKey)
          throw Object.assign(new Error("duplicate key"), { code: "23505" });
      rows.set(job.id, job);
    },
  } as unknown as JobRepository;
  const queue = {
    async enqueue(input: EnqueueJobInput) {
      queued.push(input);
    },
  } as unknown as JobQueue;
  const pool = {
    async query(sql: string, [key, type]: [string, string?]) {
      const all = [...rows.values()];
      const job = sql.includes("WHERE id = $1")
        ? rows.get(key)
        : [...all]
            .reverse()
            .find(
              (row) =>
                row.jobType === type &&
                !all.some((next) => next.idempotencyKey?.endsWith(`.after.${row.id}`)),
            );
      return {
        rows: job
          ? [
              {
                jobId: job.id,
                jobType: job.jobType,
                status: job.status,
                attempt: job.attemptCount,
                reason: job.status === "Failed" ? "processing_failed" : null,
                createdAt: String(job.createdAt),
                updatedAt: String(job.updatedAt),
                sequence: 0,
              },
            ]
          : [],
      };
    },
  } as unknown as Pool;
  const adapter = new PostgresInspectionJobs(
    pool,
    {
      jobs,
      queue,
      now: () => NOW,
      newAttemptId: () => id(nextId++),
      supervisor: { async run() {} },
    },
    {
      queueName: "media",
      policy: parseValidationPolicy({}),
      newJobId: () => id(nextId++),
    },
  );
  function put(n: number, status: JobStatus, change: { type?: string; project?: string } = {}) {
    const project = change.project ?? PROJECT;
    const job = new Job(
      jobId(id(n)),
      { kind: "media-asset", mediaAssetId: SOURCE },
      status,
      NOW,
      NOW,
      status === "Failed" ? "ffmpeg: /private/worker/path?token=raw" : null,
      status === "Queued" ? 0 : 3,
      "media",
      change.type ?? "media.derive",
      `media.derive.${project}.${SOURCE}.us128-v1.${n}`,
      1_800_000,
      3,
      { version: "us128-v1", mediaAssetId: SOURCE, projectId: project, correlationId: "first" },
    );
    rows.set(job.id, job);
    return job;
  }
  return { adapter, rows, queued, put };
}

function source(asset: typeof SOURCE, project: typeof PROJECT, n: number) {
  return MediaAsset.createUploaded({
    id: asset,
    projectId: project,
    createdAt: NOW,
    displayFilename: "clip.mp4",
    mimeType: "video/mp4",
    byteSize: 32,
    contentSha256: n.toString(16).padStart(64, "0"),
  });
}
function validated(asset: MediaAsset) {
  return MediaAsset.restore({
    ...asset.toSnapshot(),
    inspectionStatus: "completed",
    duration: "65000000",
    container: "MP4",
    videoCodec: "h264",
    width: 320,
    height: 180,
    displayWidth: 320,
    displayHeight: 180,
    rotation: 0,
    frameRateNumerator: "25",
    frameRateDenominator: "1",
    frameRateMode: "constant",
    streams: [
      {
        codecType: "video",
        codecName: "h264",
        width: 320,
        height: 180,
        sampleRate: null,
        channels: null,
      },
    ],
  }).recordValidation("cd".repeat(32), null, NOW);
}

test("derivation job: the read and the retry disclose nothing and share the inspection roles", async () => {
  const ledger = harness();
  const projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository();
  await projects.save(
    Project.create(PROJECT, "Library", OWNER, NOW)
      .grantMembership(OWNER, EDITOR, "editor", NOW)
      .grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  await media.save(validated(source(SOURCE, PROJECT, 1)));
  await media.save(source(UNCHECKED, PROJECT, 2));
  await media.save(validated(source(FOREIGN, OTHER, 3)));
  const app = await createApiApplication(
    {
      projects,
      media,
      inspectionJobs: ledger.adapter,
      objects: new MemoryObjectStorage(),
      clock: { now: () => NOW },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => SOURCE },
      presignTtlSeconds: 900,
    },
    (use) =>
      use((request, _response, next) => {
        const actor = (request as { headers: Record<string, string> }).headers["x-test-actor"];
        if (actor) bindActor(request, userId(actor));
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const call = async (
    kind: "derivation-job" | "derivation/retry" | "inspection-job" | "inspection/retry",
    actor?: string,
    project: string = PROJECT,
    asset: string = SOURCE,
  ) => {
    const response = await fetch(`${base}/projects/${project}/media/${asset}/${kind}`, {
      method: kind.endsWith("/retry") ? "POST" : "GET",
      headers: actor ? { "x-test-actor": actor } : {},
    });
    return { status: response.status, body: await response.text() };
  };
  try {
    assert.deepEqual(await call("derivation-job", OWNER), { status: 200, body: '{"job":null}' });
    assert.equal((await call("derivation/retry", OWNER)).status, 409, "no job yet");

    const failed = ledger.put(100, "Failed");
    for (const actor of [OWNER, EDITOR, VIEWER]) {
      const read = await call("derivation-job", actor);
      assert.equal(read.status, 200);
      assert.doesNotMatch(read.body, /ffmpeg|private|token|payload|us128|correlation/);
      assert.deepEqual(JSON.parse(read.body).job, {
        jobId: failed.id,
        jobType: "media.derive",
        status: "Failed",
        attempt: 3,
        reason: "processing_failed",
        createdAt: "100",
        updatedAt: "100",
        sequence: 0,
      });
    }

    // Exactly the answers of the existing inspection routes.
    for (const [mine, existing] of [
      ["derivation-job", "inspection-job"],
      ["derivation/retry", "inspection/retry"],
    ] as const) {
      for (const [actor, project, asset, status] of [
        [undefined, PROJECT, SOURCE, 401],
        [STRANGER, PROJECT, SOURCE, 404],
        [OWNER, OTHER, FOREIGN, 404],
        [OWNER, PROJECT, FOREIGN, 404],
        [OWNER, OTHER, SOURCE, 404],
        [OWNER, PROJECT, id(99), 404],
        [OWNER, "invalid", SOURCE, 400],
        [OWNER, PROJECT, "invalid", 400],
      ] as const) {
        const answer = await call(mine, actor, project, asset);
        const label = `${mine} ${actor} ${project} ${asset}`;
        assert.equal(answer.status, status, label);
        assert.equal((await call(existing, actor, project, asset)).status, status, label);
      }
    }
    // The role matrix of the inspection retry. No inspection has failed here, so an allowed role
    // passes the role check and gets 409 there, as it does for the unchecked source.
    for (const [actor, status] of [
      [OWNER, 409],
      [EDITOR, 409],
      [VIEWER, 403],
      [STRANGER, 404],
    ] as const) {
      const label = `${actor} ${status}`;
      assert.equal(
        (await call("inspection/retry", actor, PROJECT, UNCHECKED)).status,
        status,
        label,
      );
      assert.equal(
        (await call("derivation/retry", actor, PROJECT, UNCHECKED)).status,
        status,
        label,
      );
    }
    assert.equal((await call("derivation/retry", VIEWER)).status, 403);
    assert.equal(ledger.queued.length, 0, "a refused retry queues nothing");

    const accepted = await call("derivation/retry", OWNER);
    assert.equal(accepted.status, 201);
    const successor = JSON.parse(accepted.body) as { jobId: string; status: string };
    assert.notEqual(successor.jobId, failed.id);
    assert.equal(successor.status, "Queued");
    assert.equal(ledger.queued.length, 1);
    assert.equal(JSON.parse((await call("derivation-job", OWNER)).body).job.jobId, successor.jobId);

    for (const actor of [OWNER, EDITOR])
      assert.equal(
        (await call("derivation/retry", actor)).status,
        409,
        "refused while the successor is active",
      );
    assert.equal(ledger.queued.length, 1);

    const ended = ledger.put(101, "Failed");
    const byEditor = await call("derivation/retry", EDITOR);
    assert.equal(byEditor.status, 201, "an editor can retry as well");
    assert.equal(ledger.queued.length, 2);
    assert.ok(
      ledger.rows
        .get((JSON.parse(byEditor.body) as { jobId: string }).jobId)!
        .idempotencyKey!.endsWith(`.after.${ended.id}`),
    );
  } finally {
    await app.close();
  }
});

test("derivation retry: one successor per ended job, with the work of its predecessor", async () => {
  for (const status of ["Failed", "Cancelled"] as const) {
    const { adapter, rows, queued, put } = harness();
    const previous = put(100, status);
    const before = previous.toSnapshot();
    const results = await Promise.all([
      adapter.retryDerivation(PROJECT, SOURCE, previous.id, "request-a"),
      adapter.retryDerivation(PROJECT, SOURCE, previous.id, "request-b"),
    ]);
    results.push(await adapter.retryDerivation(PROJECT, SOURCE, previous.id, "request-c"));
    assert.equal(new Set(results.map((job) => job.jobId)).size, 1);
    assert.equal(rows.size, 2);
    assert.deepEqual(rows.get(previous.id)!.toSnapshot(), before, "history is immutable");
    const successor = rows.get(results[0]!.jobId)!;
    assert.equal(successor.status, "Queued");
    assert.equal(successor.jobType, "media.derive");
    assert.equal(successor.queueName, "media");
    assert.equal(successor.timeoutMs, 1_800_000);
    assert.equal(successor.maxAttempts, 3);
    assert.ok(successor.idempotencyKey?.endsWith(`.after.${previous.id}`));
    // The worker rejects any other payload key.
    assert.deepEqual(Object.keys(successor.payload).sort(), [
      "correlationId",
      "mediaAssetId",
      "projectId",
      "version",
    ]);
    // Every publication carries the stored envelope, so the queue sees one job.
    for (const message of queued) {
      assert.equal(message.id, successor.id);
      assert.deepEqual(message.payload, successor.payload);
    }
  }
});

test("derivation retry: a job that is active, finished or of other work is refused", async () => {
  const { adapter, queued, rows, put } = harness();
  const refused = [
    put(100, "Queued"),
    put(101, "Running"),
    put(102, "Retrying"),
    put(103, "Completed"),
    put(104, "Failed", { type: "media.inspect" }),
    put(105, "Failed", { project: OTHER }),
  ];
  for (const job of refused)
    await assert.rejects(
      adapter.retryDerivation(PROJECT, SOURCE, job.id, "request"),
      DerivationRetryConflict,
    );
  const failed = put(106, "Failed");
  await assert.rejects(
    adapter.retryDerivation(PROJECT, FOREIGN, failed.id, "request"),
    DerivationRetryConflict,
  );
  await assert.rejects(
    adapter.retryDerivation(PROJECT, SOURCE, id(999), "request"),
    DerivationRetryConflict,
  );
  assert.equal(rows.size, 7);
  assert.equal(queued.length, 0);
});
