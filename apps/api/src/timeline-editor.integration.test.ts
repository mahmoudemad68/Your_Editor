/** Real PostgreSQL/Redis authorization and persistence; media rendering is verified separately. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import {
  createUuidV7,
  instant,
  MediaAsset,
  mediaAssetId,
  projectId,
  userId,
  frameRate,
  Timeline,
  TrimClip,
  applyCommand,
} from "@editagent/domain";
import { BullMqJobQueue, PostgresJobRepository } from "@editagent/job-queue";
import { createApiApplication } from "./create-api-application.js";
import { TimelineEditor } from "./application/timeline-editor.js";
import type { TimelineProposals, TimelineStore } from "./application/timeline-editor.js";
import { TimelineExports, type TimelineRenderSnapshot } from "./application/timeline-exports.js";
import { GetMediaDetails } from "./application/media-details.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { DatabaseUnavailable } from "./application/database-unavailable.js";
import { createDatabasePool } from "./infrastructure/database-pool.js";
import { applyMigrations } from "./infrastructure/migrate.js";
import { PostgresProjectRepository } from "./infrastructure/postgres-project-repository.js";
import { PostgresMediaAssetRepository } from "./infrastructure/postgres-media-repository.js";
import { PostgresTimelineStore } from "./infrastructure/postgres-timeline-store.js";
import { PostgresTimelineRenders } from "./infrastructure/postgres-timeline-renders.js";
import { timelineProposals } from "./infrastructure/timeline-proposals.js";
import { JwtSessionTokens } from "./infrastructure/jwt-session-tokens.js";
import { PostgresRefreshSessionRepository } from "./infrastructure/postgres-identity-repository.js";
import { issueSessionAccess } from "./fixtures/access-session.js";
import { stallStatement } from "./fixtures/stalled-pool.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { authenticateRequest } from "./presentation/authenticate-request.js";
import { requireCookieCsrf } from "./presentation/csrf.js";
import { TimelineCaptions } from "./application/timeline-captions.js";
import { PostgresCaptionEdits } from "./infrastructure/postgres-caption-edits.js";
import { fork } from "node:child_process";
import path from "node:path";
import { parseMediaAnalysis } from "@editagent/schemas";
import { contentHash, ToolExecutor } from "@editagent/tool-sdk";
import {
  DEFAULT_CAPTION_STYLE,
  type UserId,
  type ProjectId,
  type MediaAssetId,
} from "@editagent/domain";
type EditorView = Awaited<ReturnType<TimelineEditor["read"]>>;

test(
  "manual editor fences real SDK proposals, CAS, membership, idempotent Jobs and cancellation",
  { timeout: 120_000 },
  async () => {
    const newId = () => createUuidV7(Date.now(), randomBytes(10));
    const adminUrl =
      process.env["DATABASE_URL"] ??
      "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
    const name = `editagent_editor_${process.pid}`,
      url = new URL(adminUrl);
    url.pathname = "/" + name;
    const admin = new Pool({ connectionString: adminUrl }),
      pool = new Pool({ connectionString: url.href });
    const redis = new URL(process.env["REDIS_URL"] ?? "redis://127.0.0.1:6379/0");
    redis.pathname = "/10";
    const queue = new BullMqJobQueue(redis.href),
      jobs = new PostgresJobRepository(pool);
    const now = () => instant(BigInt(Date.now())),
      projects = new PostgresProjectRepository(pool),
      media = new PostgresMediaAssetRepository(pool);
    const store = new PostgresTimelineStore(pool),
      proposals = timelineProposals(pool, store),
      objects = new MemoryObjectStorage();
    let revoke = false;
    let interleave: TimelineProposals["propose"] | undefined;
    const owner = userId(newId()),
      editorId = userId(newId()),
      viewer = userId(newId()),
      stranger = userId(newId());
    const project = projectId(newId()),
      other = projectId(newId()),
      source = mediaAssetId(newId());
    const editor = new TimelineEditor(
      projects,
      new GetMediaDetails(projects, media),
      store,
      {
        async propose(...args) {
          if (interleave) return interleave(...args);
          const result = await proposals.propose(...args);
          if (revoke)
            await pool.query(
              "UPDATE project_memberships SET role='viewer' WHERE project_id=$1 AND user_id=$2",
              [project, editorId],
            );
          return result;
        },
      },
      { now },
      newId,
    );
    const renders = new PostgresTimelineRenders(
      pool,
      {
        jobs,
        queue,
        now,
        newAttemptId: newId,
        supervisor: {
          async run() {
            throw new Error("No renderer in authorization test.");
          },
        },
      },
      "a".repeat(64),
    );
    const tokens = new JwtSessionTokens("editor-integration-signing-key-32chars");
    const sessions = new PostgresRefreshSessionRepository(pool);
    const app = await createApiApplication(
      {
        editor,
        timelineCaptions: new TimelineCaptions(new PostgresCaptionEdits(pool)),
        timelineExports: new TimelineExports(projects, editor, renders, objects, (key) =>
          objects.presignGet(key),
        ),
        projects,
        media,
        objects,
        clock: { now },
        ids: new NodeProjectIdGenerator(),
        mediaIds: new NodeMediaAssetIdGenerator(),
        presignTtlSeconds: 60,
      },
      (use) => {
        use(authenticateRequest(tokens, sessions, now));
        const csrf = requireCookieCsrf();
        use((req, res, next) => csrf(req, res as Parameters<typeof csrf>[1], next));
      },
    );
    let created = false;
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      created = true;
      await applyMigrations(pool);
      for (const actor of [owner, editorId, viewer, stranger])
        await pool.query(
          "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$test-fixture',1,1)",
          [actor, actor + "@example.test"],
        );
      for (const id of [project, other])
        await pool.query(
          "INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'editor fixture',1,1)",
          [id],
        );
      for (const [actor, role] of [
        [owner, "owner"],
        [editorId, "editor"],
        [viewer, "viewer"],
      ])
        await pool.query(
          "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,$3,1)",
          [project, actor, role],
        );
      await pool.query(
        "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,'owner',1)",
        [other, stranger],
      );
      const uploaded = MediaAsset.createUploaded({
        id: source,
        projectId: project,
        createdAt: now(),
        displayFilename: "fixture.mp4",
        mimeType: "video/mp4",
        byteSize: 100,
        contentSha256: "b".repeat(64),
      });
      await media.save(uploaded);
      await media.saveInspection(
        uploaded.recordInspection(
          {
            container: "mp4",
            videoCodec: "h264",
            audioCodec: null,
            width: 640,
            height: 360,
            displayWidth: 640,
            displayHeight: 360,
            rotation: 0,
            frameRate: frameRate(30n, 1n),
            frameRateMode: "constant",
            duration: 2_000_000n,
            colorSpace: null,
            audioChannels: null,
            sampleRate: null,
            streams: [
              {
                codecType: "video",
                codecName: "h264",
                width: 640,
                height: 360,
                sampleRate: null,
                channels: null,
              },
            ],
          },
          now(),
        ),
        0n,
      );
      // Validated fixture state for authorization tests only. The demo uses real sandbox inspection.
      await pool.query(
        "UPDATE media_assets SET validation_status='validated',validation_policy_signature=$2,validation_source_sha256=content_sha256,validation_checked_at=updated_at WHERE id=$1",
        [source, "c".repeat(64)],
      );
      await app.listen(0, "127.0.0.1");
      const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/projects`;
      const headers = async (actor = owner) => ({
        "content-type": "application/json",
        cookie: `editagent_access=${(await issueSessionAccess(tokens, sessions, actor, now())).token}; editagent_csrf=fixture-csrf`,
        "x-editagent-csrf": "fixture-csrf",
      });
      const post = async (route: string, body: object, actor = owner) =>
        fetch(base + route, {
          method: "POST",
          headers: await headers(actor),
          body: JSON.stringify(body),
        });
      assert.equal(
        (
          await fetch(base + `/${project}/timelines`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-user-id": owner },
            body: JSON.stringify({ mediaAssetId: source }),
          })
        ).status,
        401,
      );
      const noCsrf = await headers();
      delete (noCsrf as Partial<typeof noCsrf>)["x-editagent-csrf"];
      assert.equal(
        (
          await fetch(base + `/${project}/timelines`, {
            method: "POST",
            headers: noCsrf,
            body: JSON.stringify({ mediaAssetId: source }),
          })
        ).status,
        403,
      );
      assert.equal(
        (await post(`/${project}/timelines`, { mediaAssetId: source }, viewer)).status,
        403,
      );
      assert.equal(
        (await post(`/${other}/timelines`, { mediaAssetId: source }, stranger)).status,
        404,
      );
      assert.equal(
        (await post(`/${project}/timelines`, { mediaAssetId: source, actorId: stranger })).status,
        400,
      );
      const creation = await post(`/${project}/timelines`, { mediaAssetId: source });
      assert.equal(creation.status, 201);
      const initial = (await creation.json()) as EditorView,
        timeline = initial.timeline.id,
        clip = initial.timeline.tracks[0]!.clips[0]!.id;
      await checkConcurrentTimelineEdits({
        pool,
        store,
        proposals,
        project,
        source,
        owner,
        databaseUrl: url.href,
        post,
        control: (value) => {
          interleave = value;
        },
      });
      const edits = await Promise.all(
        ["200000", "300000"].map((startUs) =>
          post(`/${project}/timelines/${timeline}/trim`, {
            stateSha256: initial.stateSha256,
            clipId: clip,
            startUs,
            endUs: "1800000",
          }),
        ),
      );
      assert.deepEqual(edits.map((response) => response.status).sort(), [201, 409]);
      let current = (await (
        await fetch(base + `/${project}/timelines/${timeline}`, { headers: await headers(viewer) })
      ).json()) as EditorView;
      revoke = true;
      assert.equal(
        (
          await post(
            `/${project}/timelines/${timeline}/split`,
            { stateSha256: current.stateSha256, clipId: clip, atUs: "1000000" },
            editorId,
          )
        ).status,
        409,
      );
      assert.equal((await store.load(project, timeline)).stateSha256, current.stateSha256);
      revoke = false;
      // The revocation above demoted the editor for good; later checks need a real editor.
      await pool.query(
        "UPDATE project_memberships SET role='editor' WHERE project_id=$1 AND user_id=$2",
        [project, editorId],
      );
      const request = {
        stateSha256: current.stateSha256,
        requestId: "req_" + randomBytes(16).toString("hex"),
      };
      const submitted = await post(`/${project}/timelines/${timeline}/render`, request);
      assert.equal(submitted.status, 201);
      const first = (await submitted.json()) as TimelineRenderSnapshot,
        duplicate = (await (
          await post(`/${project}/timelines/${timeline}/render`, request)
        ).json()) as TimelineRenderSnapshot;
      assert.equal(first.jobId, duplicate.jobId);
      assert.equal(first.profile, "final");
      assert.equal(first.stateSha256, current.stateSha256);
      assert.equal(first.failureReason, null);
      const renderPath = `/${project}/timelines/${timeline}/render`;
      assert.equal((await post(renderPath, { ...request, profile: "preview" })).status, 409);
      for (const profile of ["4k", "final\n", "", null, { crf: 0 }])
        assert.equal((await post(renderPath, { ...request, profile })).status, 400);
      const loudness = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
      for (const bad of [
        null,
        "-14",
        [],
        { integratedLufs: -14 },
        { ...loudness, integratedLufs: 0 },
        { ...loudness, filter: "volume=9" },
      ])
        assert.equal((await post(renderPath, { ...request, loudness: bad })).status, 400);
      // The target is part of the request: the same ID cannot start another render.
      assert.equal((await post(renderPath, { ...request, loudness })).status, 409);
      const admitted = (
        await pool.query("SELECT payload,timeout_ms FROM jobs WHERE id=$1", [first.jobId])
      ).rows[0];
      assert.equal(admitted.payload.profile, "final");
      assert.equal(Number(admitted.timeout_ms), 600_000);
      assert.equal(
        (
          await fetch(base + `/${other}/exports/${first.jobId}`, {
            headers: await headers(stranger),
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await fetch(base + `/${project}/exports/${first.jobId}/download`, {
            headers: await headers(),
          })
        ).status,
        409,
      );
      assert.equal(
        (await post(`/${project}/exports/${first.jobId}/cancel`, {}, viewer)).status,
        403,
      );
      const cancelled = await post(`/${project}/exports/${first.jobId}/cancel`, {});
      assert.equal(cancelled.status, 201);
      assert.equal(((await cancelled.json()) as TimelineRenderSnapshot).status, "Cancelled");
      assert.equal(
        (await pool.query("SELECT count(*) FROM jobs WHERE job_type='render.remotion'")).rows[0]
          .count,
        "1",
      );
      current = (await (
        await fetch(base + `/${project}/timelines/${timeline}`, { headers: await headers() })
      ).json()) as EditorView;
      assert.equal(current.timeline.tracks[0]!.clips.length, 1);
      await checkCaptionLifecycle({
        pool,
        url: url.href,
        owner,
        viewer,
        stranger,
        project,
        other,
        source,
        current,
        base,
        headers,
        post,
        newId,
      });
      await checkTwoEditorCaptionUndo({
        pool,
        store,
        media,
        now,
        owner,
        editor: editorId,
        viewer,
        stranger,
        project,
        other,
        source,
        base,
        headers,
        post,
        newId,
      });
    } finally {
      await app.close();
      await queue.close(true);
      await pool.end();
      if (created) await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    }
  },
);

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}
async function boundedBarrier(reached: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      reached,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Concurrency barrier not reached.")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function waitForDatabaseLock(pool: Pool, pid: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = await pool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [
      pid,
    ]);
    if (row.rows[0]?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Database lock barrier not reached.");
}
/** Real PostgreSQL and HTTP, with test-only scheduling at the existing store port.
 * No mocked SQL, fabricated proposals or production test endpoints. */
async function checkConcurrentTimelineEdits(p: {
  pool: Pool;
  store: PostgresTimelineStore;
  proposals: TimelineProposals;
  project: ProjectId;
  source: MediaAssetId;
  owner: UserId;
  databaseUrl: string;
  post: (route: string, body: object, actor?: UserId) => Promise<Response>;
  control: (value: TimelineProposals["propose"] | undefined) => void;
}) {
  // A test-database-only trigger observes committed effects in the SAME
  // transaction as the actual UPDATE. A rolled-back write leaves no trace.
  await p.pool
    .query(`CREATE TABLE qa93_timeline_writes(timeline_id uuid, before_hash text, after_hash text);
    CREATE FUNCTION qa93_record_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO qa93_timeline_writes VALUES(NEW.id,OLD.state_sha256,NEW.state_sha256); RETURN NEW;
    END; $$;
    CREATE TRIGGER qa93_record_write AFTER UPDATE ON editing_timelines FOR EACH ROW EXECUTE FUNCTION qa93_record_write()`);
  assert.equal(
    (await p.pool.query("SHOW transaction_isolation")).rows[0].transaction_isolation,
    "read committed",
  );
  const create = async () => {
    const response = await p.post(`/${p.project}/timelines`, { mediaAssetId: p.source });
    assert.equal(response.status, 201);
    const initial = (await response.json()) as EditorView,
      id = initial.timeline.id;
    return {
      initial,
      id,
      clipId: initial.timeline.tracks[0]!.clips[0]!.id,
      route: `/${p.project}/timelines/${id}/trim`,
    };
  };
  const writes = async (id: string) =>
    (
      await p.pool.query(
        "SELECT before_hash,after_hash FROM qa93_timeline_writes WHERE timeline_id=$1",
        [id],
      )
    ).rows;
  const same = async (id: string, committed: EditorView) => {
    const saved = await p.store.load(p.project, id);
    assert.equal(saved.stateSha256, committed.stateSha256);
    assert.deepEqual(saved.timeline.toSnapshot(), committed.timeline);
    assert.equal(contentHash(committed.timeline), committed.stateSha256);
  };
  const toolRows = async () =>
    Number((await p.pool.query("SELECT count(*) FROM tool_executions")).rows[0].count);
  for (const internalFailure of [false, true]) {
    const { initial, id, clipId, route } = await create(),
      ready = barrier(),
      resume = barrier();
    let reads = 0;
    const gatedStore: TimelineStore = {
      async load(...args) {
        // SDK authority -> tool basis -> final authority -> command validation.
        if (++reads === 4) {
          ready.release();
          await resume.reached;
          if (internalFailure) throw new Error("private internal failure control");
        }
        return p.store.load(...args);
      },
      save: (...args) => p.store.save(...args),
    };
    const gated = timelineProposals(p.pool, gatedStore);
    p.control((...args) =>
      args[4].endUs === "1800000" ? gated.propose(...args) : p.proposals.propose(...args),
    );
    const input = { stateSha256: initial.stateSha256, clipId, startUs: "0", endUs: "1800000" },
      loser = p.post(route, input);
    try {
      await boundedBarrier(ready.reached);
      await same(id, initial);
      const winner = await p.post(route, { ...input, endUs: "1200000" });
      assert.equal(winner.status, 201);
      const committed = (await winner.json()) as EditorView;
      assert.equal(committed.timeline.tracks[0]!.clips[0]!.outPoint, "1200000");
      resume.release();
      const rejected = await loser;
      assert.equal(rejected.status, internalFailure ? 500 : 409);
      assert.equal(
        JSON.stringify(await rejected.json()).includes("private internal failure control"),
        false,
      );
      await same(id, committed);
      assert.deepEqual(await writes(id), [
        { before_hash: initial.stateSha256, after_hash: committed.stateSha256 },
      ]);
      const audit = (
        await p.pool.query(
          "SELECT outcome,code,cost_micros FROM tool_executions WHERE project_id=$1 AND input_hash=$2",
          [p.project, contentHash({ clipId, startUs: "0", endUs: "1800000" })],
        )
      ).rows;
      assert.equal(audit.length, 1);
      assert.equal(audit[0].outcome, "failed");
      assert.equal(audit[0].code, internalFailure ? "execution_failed" : "invalid_commands");
      assert.equal(audit[0].cost_micros, "0");
      p.control(undefined);
      const beforeReplay = await toolRows();
      assert.equal((await p.post(route, input)).status, 409);
      await same(id, committed);
      assert.equal((await writes(id)).length, 1);
      assert.equal(await toolRows(), beforeReplay, "A stale replay never re-executes a proposal.");
      // Simultaneous current and stale bases: only the current basis is eligible.
      const different = await Promise.all([
        p.post(route, { ...input, stateSha256: committed.stateSha256, endUs: "900000" }),
        p.post(route, input),
      ]);
      assert.deepEqual(
        different.map((r) => r.status),
        [201, 409],
      );
      await same(id, (await different[0]!.json()) as EditorView);
      assert.equal((await writes(id)).length, 2);
    } finally {
      resume.release();
      await loser;
      p.control(undefined);
    }
  }
  for (const identical of [false, true]) {
    const { initial, id, clipId, route } = await create(),
      ready = barrier(),
      gates = [barrier(), barrier()];
    let started = 0,
      completed = 0;
    p.control(async (...args) => {
      const slot = started++;
      const proposal = await p.proposals.propose(...args);
      if (++completed === 2) ready.release();
      await gates[slot]!.reached;
      return proposal;
    });
    const input = { stateSha256: initial.stateSha256, clipId, startUs: "0", endUs: "1200000" };
    const requests = [
      p.post(route, input),
      p.post(route, { ...input, endUs: identical ? "1200000" : "1800000" }),
    ];
    try {
      await boundedBarrier(ready.reached);
      gates[0]!.release();
      const winner = await Promise.race(requests);
      assert.equal(winner.status, 201);
      const committed = (await winner.clone().json()) as EditorView;
      gates[1]!.release();
      const results = await Promise.all(requests);
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
      await same(id, committed);
      assert.deepEqual(await writes(id), [
        { before_hash: initial.stateSha256, after_hash: committed.stateSha256 },
      ]);
      p.control(undefined);
      const beforeReplay = await toolRows();
      assert.equal((await p.post(route, input)).status, 409);
      assert.equal(await toolRows(), beforeReplay);
      await same(id, committed);
    } finally {
      gates.forEach((g) => g.release());
      await Promise.all(requests);
      p.control(undefined);
    }
  }
  // Actual PostgreSQL cancellation while a CAS statement is blocked: no partial
  // UPDATE/observer row, then a fresh repository and legitimate HTTP retry.
  const cancelled = await create(),
    blocker = await p.pool.connect(),
    writer = await p.pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM editing_timelines WHERE id=$1 FOR UPDATE", [cancelled.id]);
    const pid = Number((await writer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    const next = applyCommand(
      Timeline.restore(cancelled.initial.timeline),
      TrimClip(createUuidV7(Date.now(), randomBytes(10)), cancelled.id, {
        clipId: cancelled.clipId,
        startUs: "0",
        endUs: "1200000",
      }),
    ).timeline;
    const pending = new PostgresTimelineStore({ query: writer.query.bind(writer) })
      .save(p.owner, next, cancelled.initial.stateSha256)
      .then(
        () => null,
        (error: unknown) => error,
      );
    await waitForDatabaseLock(p.pool, pid);
    assert.equal(
      (await p.pool.query("SELECT pg_cancel_backend($1) AS stopped", [pid])).rows[0].stopped,
      true,
    );
    const error = await pending;
    assert.equal((error as { code: string }).code, "57014");
    await blocker.query("ROLLBACK");
    await same(cancelled.id, cancelled.initial);
    assert.equal((await writes(cancelled.id)).length, 0);
    const fresh = new PostgresTimelineStore(p.pool);
    assert.equal(
      (await fresh.load(p.project, cancelled.id)).stateSha256,
      cancelled.initial.stateSha256,
    );
    const retry = await p.post(cancelled.route, {
      stateSha256: cancelled.initial.stateSha256,
      clipId: cancelled.clipId,
      startUs: "0",
      endUs: "1200000",
    });
    assert.equal(retry.status, 201);
    await same(cancelled.id, (await retry.json()) as EditorView);
    assert.equal((await writes(cancelled.id)).length, 1);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    writer.release();
  }
  // Real process loss AFTER commit, followed by a new process replay. The tool
  // is proposal-only; completed Timeline effects cannot be repeated by old hash.
  const crash = await create(),
    request = {
      actor: p.owner,
      project: p.project,
      timeline: crash.id,
      expectedSha256: crash.initial.stateSha256,
      input: { clipId: crash.clipId, startUs: "0", endUs: "1200000" },
    };
  const spawn = (mode: "commit" | "replay") => {
    const child = fork(path.resolve(__dirname, "../../../tools/test/timeline-cas-worker.cjs"), [], {
      env: { ...process.env, DATABASE_URL: p.databaseUrl, TIMELINE_CAS_TEST: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const message = new Promise<{ phase: string; hash?: string }>((resolve, reject) => {
      child.once("message", (value) => resolve(value as { phase: string; hash?: string }));
      child.once("error", reject);
      child.once("exit", () => reject(new Error("CAS process exited before checkpoint.")));
    });
    child.send({ ...request, mode });
    return { child, message };
  };
  const first = spawn("commit");
  try {
    let message!: { phase: string; hash?: string };
    await boundedBarrier(
      first.message.then((v) => {
        message = v;
      }),
    );
    assert.equal(message.phase, "committed");
    const committed = await p.store.load(p.project, crash.id);
    assert.equal(committed.stateSha256, message.hash);
    const exit = new Promise((resolve) => first.child.once("exit", resolve));
    first.child.kill("SIGKILL");
    await exit;
    const beforeReplay = await toolRows(),
      second = spawn("replay");
    try {
      await boundedBarrier(
        second.message.then((v) => {
          assert.equal(v.phase, "conflict");
        }),
      );
    } finally {
      if (second.child.exitCode === null && second.child.signalCode === null) {
        const exited = new Promise((resolve) => second.child.once("exit", resolve));
        second.child.kill("SIGKILL");
        await exited;
      }
    }
    assert.equal(await toolRows(), beforeReplay);
    assert.equal((await writes(crash.id)).length, 1);
    assert.equal((await p.store.load(p.project, crash.id)).stateSha256, committed.stateSha256);
  } finally {
    first.child.kill("SIGKILL");
  }
  await checkStalledEdits({ ...p, create, same, writes });
  assert.equal((await p.pool.query("SELECT count(*) FROM jobs")).rows[0].count, "0");
  assert.equal(
    (await p.pool.query("SELECT count(*) FROM editing_output_intents")).rows[0].count,
    "0",
  );
  assert.equal((await p.pool.query("SELECT count(*) FROM derived_assets")).rows[0].count, "0");
  assert.equal((await p.pool.query("SELECT count(*) FROM tool_remote_calls")).rows[0].count, "0");
  assert.equal(
    (await p.pool.query("SELECT count(*) FROM tool_executions WHERE outcome='running'")).rows[0]
      .count,
    "0",
  );
  console.info(
    "QA93_F2_CONCURRENCY PASS: deterministic late validation, CAS, identical/stale replay, unrelated 500, PostgreSQL cancellation and process restart; no duplicate effects.",
  );
}

/** The API's own pool, with a statement limit short enough for a test. */
const boundedPool = (databaseUrl: string) =>
  createDatabasePool({
    databaseUrl,
    databaseConnectTimeoutMs: 2_000,
    databaseStatementTimeoutMs: 1_000,
  });

/** What the newest tool execution left behind. `transitions` is its budget ledger. */
async function newestExecution(pool: Pool) {
  return (
    await pool.query<{ outcome: string; code: string; cost_micros: string; transitions: string }>(
      `SELECT e.outcome,e.code,e.cost_micros,
        (SELECT COALESCE(string_agg(t.kind||' '||t.cost_micros||' '||t.evidence,', ' ORDER BY t.sequence),'')
         FROM tool_budget_transitions t WHERE t.execution_id=e.id) AS transitions
       FROM tool_executions e ORDER BY e.started_at_ms DESC,e.id DESC LIMIT 1`,
    )
  ).rows[0]!;
}

/** One statement of an edit reaches the statement limit and the next one works again. */
async function checkStalledEdits(
  p: Pick<
    Parameters<typeof checkConcurrentTimelineEdits>[0],
    "pool" | "databaseUrl" | "post" | "control"
  > & {
    create: () => Promise<{ initial: EditorView; id: string; clipId: string; route: string }>;
    same: (id: string, committed: EditorView) => Promise<void>;
    writes: (id: string) => Promise<unknown[]>;
  },
) {
  const bounded = boundedPool(p.databaseUrl);
  const admitted = "reserved 0 admission, ";
  try {
    for (const [step, text, nth, outcome, transitions] of [
      ["authorize the call", "SELECT m.role FROM", 1, "rejected", ""],
      ["load the timeline", "FROM editing_timelines", 1, "rejected", ""],
      ["reserve the budget", "INSERT INTO tool_cost_reservations", 1, "rejected", ""],
      [
        "record the start",
        "SET execution_start='started'",
        1,
        "failed",
        admitted + "settled 0 in_process_not_started",
      ],
      [
        "authorize the source",
        "SELECT id FROM media_assets",
        1,
        "failed",
        admitted + "settled 0 effects_unconfirmed",
      ],
      [
        "authorize the result",
        "SELECT m.role FROM",
        3,
        "failed",
        admitted + "settled 0 effects_unconfirmed",
      ],
    ] as const) {
      const { initial, id, clipId, route } = await p.create();
      const stall = stallStatement(bounded, text, nth);
      const proposals = timelineProposals(stall.pool, new PostgresTimelineStore(stall.pool));
      p.control((...args) => proposals.propose(...args));
      const input = { stateSha256: initial.stateSha256, clipId, startUs: "0", endUs: "1200000" };
      const refused = await p.post(route, input);
      const problem = (await refused.json()) as { title: string; detail: string };
      assert.ok(stall.stalled(), step);
      assert.equal(refused.status, 503, step);
      assert.equal(problem.title, "Service Unavailable", step);
      assert.equal(
        problem.detail,
        "The service is temporarily unavailable. Try again shortly.",
        step,
      );
      assert.deepEqual(
        await newestExecution(p.pool),
        { outcome, code: "audit_recovery_failed", cost_micros: "0", transitions },
        step,
      );
      await p.same(id, initial);
      assert.deepEqual(await p.writes(id), [], step);
      const repeated = await p.post(route, input);
      assert.equal(repeated.status, 201, step);
      await p.same(id, (await repeated.json()) as EditorView);
      assert.equal((await p.writes(id)).length, 1, step);
    }
  } finally {
    p.control(undefined);
    await bounded.end();
  }
}

/** Synthetic analysis below qualifies lifecycle authority only, never ASR accuracy. */
async function checkCaptionLifecycle(p: {
  pool: Pool;
  url: string;
  owner: UserId;
  viewer: UserId;
  stranger: UserId;
  project: ProjectId;
  other: ProjectId;
  source: MediaAssetId;
  current: Awaited<ReturnType<TimelineEditor["read"]>>;
  base: string;
  headers: (actor?: UserId) => Promise<Record<string, string>>;
  post: (route: string, body: object, actor?: UserId) => Promise<Response>;
  newId: () => string;
}) {
  const {
      pool,
      owner,
      viewer,
      stranger,
      project,
      other,
      source,
      current,
      base,
      headers,
      post,
      newId,
    } = p,
    timeline = current.timeline.id;
  const doc = parseMediaAnalysis({
    schemaVersion: "1.0.0",
    mediaAssetId: source,
    source: { sha256: "b".repeat(64), durationUs: "2000000" },
    provenance: { producer: "caption-lifecycle-fixture", producerVersion: "1.0.0" },
    sections: {
      metadata: { status: "not_available" },
      audio: { status: "not_available" },
      scenes: { status: "not_available" },
      faces: { status: "not_available" },
      objects: { status: "not_available" },
      transcript: {
        status: "completed",
        provenance: {
          analyzer: "caption-lifecycle-fixture",
          analyzerVersion: "1.0.0",
          sourceSha256: "b".repeat(64),
          configurationSha256: "c".repeat(64),
          model: { name: "faster-whisper-small", version: "fixture-only", sha256: "d".repeat(64) },
        },
        data: {
          language: "en",
          segments: [
            {
              id: "fixture-0",
              text: "Hi مَرْحَبًا",
              startUs: "300000",
              endUs: "1200000",
              words: [
                { text: "Hi", startUs: "300000", endUs: "600000", confidence: 0.9 },
                { text: "مَرْحَبًا", startUs: "700000", endUs: "1200000" },
              ],
            },
          ],
        },
      },
    },
  });
  await pool.query(
    "INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)",
    [source, project, "b".repeat(64), JSON.stringify(doc)],
  );
  const route = `/${project}/timelines/${timeline}/captions`;
  const request = {
    stateSha256: current.stateSha256,
    requestId: newId(),
    assetId: source,
    sourceSha256: "b".repeat(64),
    analysisSha256: contentHash(doc),
    style: DEFAULT_CAPTION_STYLE,
  };
  assert.equal(
    (await fetch(base + route + `/sources/${source}`, { headers: await headers() })).status,
    200,
  );
  assert.equal(
    (
      await fetch(base + route, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": owner },
        body: JSON.stringify(request),
      })
    ).status,
    401,
  );
  const noCsrf = await headers();
  delete noCsrf["x-editagent-csrf"];
  assert.equal(
    (await fetch(base + route, { method: "POST", headers: noCsrf, body: JSON.stringify(request) }))
      .status,
    403,
  );
  const tiny = structuredClone(doc);
  if (tiny.sections.transcript.status !== "completed") throw new Error("Fixture must be complete.");
  tiny.sections.transcript.provenance.model = {
    name: "faster-whisper-tiny",
    version: "fixture-only",
    sha256: "e".repeat(64),
  };
  await pool.query("UPDATE media_analyses SET document=$2::jsonb WHERE media_asset_id=$1", [
    source,
    JSON.stringify(tiny),
  ]);
  try {
    assert.equal(
      (await fetch(base + route + `/sources/${source}`, { headers: await headers() })).status,
      409,
    );
  } finally {
    await pool.query("UPDATE media_analyses SET document=$2::jsonb WHERE media_asset_id=$1", [
      source,
      JSON.stringify(doc),
    ]);
  }
  assert.equal((await post(route, request, viewer)).status, 404);
  assert.equal((await post(route, request, stranger)).status, 404);
  assert.equal(
    (await post(`/${other}/timelines/${timeline}/captions`, request, stranger)).status,
    404,
  );
  for (const mutation of [
    { style: { ...DEFAULT_CAPTION_STYLE, css: "url(https://example.com)" } },
    { actorId: stranger },
    { permissions: ["project.owner"] },
  ])
    assert.equal((await post(route, { ...request, ...mutation })).status, 400);
  const bad = await post(route, { ...request, requestId: newId(), analysisSha256: "e".repeat(64) });
  assert.equal(bad.status, 409);
  const before = contentHash(
    await new PostgresCaptionEdits(pool).source(owner, project, timeline, source),
  );
  // One statement of a caption edit reaches the statement limit. That says nothing
  // about the Timeline, so it is not a conflict, and the same edit works afterwards.
  const bounded = boundedPool(p.url);
  try {
    for (const text of [
      "INSERT INTO tool_cost_reservations",
      "SET execution_start='started'",
      "SELECT a.document,m.duration",
    ]) {
      const stall = stallStatement(bounded, text);
      const requestId = newId();
      await assert.rejects(
        () =>
          new PostgresCaptionEdits(stall.pool).execute(owner, project, timeline, {
            requestId,
            stateSha256: current.stateSha256,
            operation: "add-caption",
            input: {
              assetId: source,
              sourceSha256: request.sourceSha256,
              analysisSha256: request.analysisSha256,
              style: DEFAULT_CAPTION_STYLE,
            },
          }),
        DatabaseUnavailable,
        text,
      );
      assert.ok(stall.stalled(), text);
      const execution = await newestExecution(pool);
      assert.equal(execution.code, "audit_recovery_failed", text);
      assert.equal(execution.cost_micros, "0", text);
      assert.deepEqual(
        (
          await pool.query(
            `SELECT c.status,t.state_sha256 FROM editing_caption_commands c
             JOIN editing_timelines t ON t.id=c.timeline_id WHERE c.request_id=$1`,
            [requestId],
          )
        ).rows,
        [{ status: "admitted", state_sha256: current.stateSha256 }],
        text,
      );
    }
  } finally {
    await bounded.end();
  }
  const added = await post(route, request);
  assert.equal(added.status, 201);
  const saved = (await added.json()) as typeof current;
  const caption = saved.timeline.captionsV1![0]!;
  assert.equal(caption.blocks.flatMap((b) => b.lines.flat()).length, 2);
  assert.equal(caption.blocks[0]!.lines.flat()[1]!.confidence, null);
  assert.equal((await post(route, request)).status, 201);
  assert.equal(
    (await pool.query("SELECT count(*) FROM editing_caption_commands WHERE status='committed'"))
      .rows[0].count,
    "1",
  );
  const read = await fetch(base + `/${project}/timelines/${timeline}`, {
    headers: await headers(),
  });
  assert.deepEqual(((await read.json()) as typeof current).timeline, saved.timeline);
  const history = await fetch(base + route + "/history", { headers: await headers(viewer) });
  const list = (await history.json()) as { id: string; status: string }[];
  assert.equal(list.filter((r) => r.status === "committed").length, 1);
  assert.equal(JSON.stringify(list).includes("مَرْحَبًا"), false);
  assert.equal(
    (await fetch(base + route + "/history", { headers: await headers(stranger) })).status,
    404,
  );
  const styleRequest = {
    stateSha256: saved.stateSha256,
    requestId: newId(),
    style: { ...DEFAULT_CAPTION_STYLE, highlight: "#00ff00" },
  };
  const styledResponse = await post(route + `/${caption.id}/style`, styleRequest);
  assert.equal(styledResponse.status, 201);
  const styled = (await styledResponse.json()) as typeof current;
  assert.deepEqual(styled.timeline.captionsV1![0]!.blocks, caption.blocks);
  // Real process death after durable proposal receipt, before Timeline commit.
  const crashRequest = {
    stateSha256: styled.stateSha256,
    requestId: newId(),
    operation: "update-caption-style" as const,
    input: { captionId: caption.id, style: { ...DEFAULT_CAPTION_STYLE, highlight: "#ff0000" } },
  };
  const child = fork(path.resolve(__dirname, "../../../tools/test/caption-crash-worker.cjs"), [], {
    env: { ...process.env, DATABASE_URL: p.url, CAPTION_CRASH_TEST: "1" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    const barrier = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Caption receipt barrier timed out.")),
        10000,
      );
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Caption test process exited before its barrier."));
      });
      child.once("message", (m: unknown) => {
        clearTimeout(timer);
        if ((m as { phase: string }).phase === "receipt-recorded") resolve();
        else reject(new Error("Caption receipt barrier failed."));
      });
      child.once("error", reject);
    });
    child.send({ actor: owner, project, timeline, request: crashRequest });
    await barrier;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGKILL");
    await exited;
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  const restarted = new PostgresCaptionEdits(pool);
  await assert.rejects(() => restarted.execute(owner, project, timeline, crashRequest));
  assert.equal(
    (await pool.query("SELECT state_sha256 FROM editing_timelines WHERE id=$1", [timeline])).rows[0]
      .state_sha256,
    styled.stateSha256,
  );
  const pending = (
    await pool.query("SELECT id,status FROM editing_caption_commands WHERE request_id=$1", [
      crashRequest.requestId,
    ])
  ).rows[0];
  assert.equal(pending.status, "admitted");
  assert.equal(
    (await pool.query("SELECT outcome FROM tool_executions WHERE id=$1", [pending.id])).rows[0]
      .outcome,
    "succeeded",
  );
  const latest = (
    await pool.query(
      "SELECT id FROM editing_caption_commands WHERE status='committed' ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0].id;
  assert.equal(
    (await post(route + `/${latest}/undo`, { stateSha256: saved.stateSha256 })).status,
    409,
  );
  const undone = await post(route + `/${latest}/undo`, { stateSha256: styled.stateSha256 });
  assert.equal(undone.status, 201);
  assert.deepEqual(((await undone.json()) as typeof current).timeline, saved.timeline);
  assert.equal(
    (await post(route + `/${latest}/undo`, { stateSha256: saved.stateSha256 })).status,
    409,
  );
  assert.equal(contentHash(await restarted.source(owner, project, timeline, source)), before);
  // Revoke AFTER the successful proposal receipt and before the durable edit.
  const original = ToolExecutor.prototype.executeWithIdentity;
  ToolExecutor.prototype.executeWithIdentity = async function (
    ...args: Parameters<ToolExecutor["executeWithIdentity"]>
  ) {
    const result = await original.apply(this, args);
    await pool.query(
      "UPDATE project_memberships SET role='viewer' WHERE project_id=$1 AND user_id=$2",
      [project, owner],
    );
    return result;
  };
  try {
    await assert.rejects(() =>
      restarted.execute(owner, project, timeline, {
        requestId: newId(),
        stateSha256: saved.stateSha256,
        operation: "update-caption-style",
        input: { captionId: caption.id, style: { ...DEFAULT_CAPTION_STYLE, highlight: "#ff00ff" } },
      }),
    );
  } finally {
    ToolExecutor.prototype.executeWithIdentity = original;
    await pool.query(
      "UPDATE project_memberships SET role='owner' WHERE project_id=$1 AND user_id=$2",
      [project, owner],
    );
  }
  assert.equal(
    (await pool.query("SELECT state_sha256 FROM editing_timelines WHERE id=$1", [timeline])).rows[0]
      .state_sha256,
    saved.stateSha256,
  );
  const priorAdmission = (await pool.query("SELECT count(*) FROM editing_caption_commands")).rows[0]
    .count;
  await pool.query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id=$1 AND user_id=$2",
    [project, owner],
  );
  try {
    assert.equal((await post(route, { ...request, requestId: newId() })).status, 404);
  } finally {
    await pool.query(
      "UPDATE project_memberships SET role='owner' WHERE project_id=$1 AND user_id=$2",
      [project, owner],
    );
  }
  assert.equal(
    (await pool.query("SELECT count(*) FROM editing_caption_commands")).rows[0].count,
    priorAdmission,
  );
}

/**
 * QA-UIQCI3-2: shared caption history, personal undo. Two real editors on one Timeline,
 * each undoing only their own newest command whose result is the current hash.
 */
async function checkTwoEditorCaptionUndo(p: {
  pool: Pool;
  store: PostgresTimelineStore;
  media: PostgresMediaAssetRepository;
  now: () => ReturnType<typeof instant>;
  owner: UserId;
  editor: UserId;
  viewer: UserId;
  stranger: UserId;
  project: ProjectId;
  other: ProjectId;
  source: MediaAssetId;
  base: string;
  headers: (actor?: UserId) => Promise<Record<string, string>>;
  post: (route: string, body: object, actor?: UserId) => Promise<Response>;
  newId: () => string;
}) {
  const { pool, store, media, now, owner, editor, viewer, stranger, project, other, source } = p;
  const { base, headers, post, newId } = p;
  // Precondition: B is a real editor here, not left demoted by an earlier membership check.
  const roleOf = async (actor: UserId) =>
    (
      await pool.query("SELECT role FROM project_memberships WHERE project_id=$1 AND user_id=$2", [
        project,
        actor,
      ])
    ).rows[0]?.role as string | undefined;
  assert.equal(await roleOf(owner), "owner");
  assert.equal(await roleOf(editor), "editor");
  // A second validated source with Small analysis, so each editor owns one caption track.
  const second = mediaAssetId(newId()),
    secondSha = "f".repeat(64);
  const uploaded = MediaAsset.createUploaded({
    id: second,
    projectId: project,
    createdAt: now(),
    displayFilename: "second.mp4",
    mimeType: "video/mp4",
    byteSize: 100,
    contentSha256: secondSha,
  });
  await media.save(uploaded);
  await media.saveInspection(
    uploaded.recordInspection(
      {
        container: "mp4",
        videoCodec: "h264",
        audioCodec: null,
        width: 640,
        height: 360,
        displayWidth: 640,
        displayHeight: 360,
        rotation: 0,
        frameRate: frameRate(30n, 1n),
        frameRateMode: "constant",
        duration: 2_000_000n,
        colorSpace: null,
        audioChannels: null,
        sampleRate: null,
        streams: [
          {
            codecType: "video",
            codecName: "h264",
            width: 640,
            height: 360,
            sampleRate: null,
            channels: null,
          },
        ],
      },
      now(),
    ),
    0n,
  );
  await pool.query(
    "UPDATE media_assets SET validation_status='validated',validation_policy_signature=$2,validation_source_sha256=content_sha256,validation_checked_at=updated_at WHERE id=$1",
    [second, "c".repeat(64)],
  );
  const secondDoc = parseMediaAnalysis({
    schemaVersion: "1.0.0",
    mediaAssetId: second,
    source: { sha256: secondSha, durationUs: "2000000" },
    provenance: { producer: "caption-undo-fixture", producerVersion: "1.0.0" },
    sections: {
      metadata: { status: "not_available" },
      audio: { status: "not_available" },
      scenes: { status: "not_available" },
      faces: { status: "not_available" },
      objects: { status: "not_available" },
      transcript: {
        status: "completed",
        provenance: {
          analyzer: "caption-undo-fixture",
          analyzerVersion: "1.0.0",
          sourceSha256: secondSha,
          configurationSha256: "c".repeat(64),
          model: { name: "faster-whisper-small", version: "fixture-only", sha256: "d".repeat(64) },
        },
        data: {
          language: "ar",
          segments: [
            {
              id: "fixture-0",
              text: "مرحبا Hello",
              startUs: "300000",
              endUs: "1200000",
              words: [
                { text: "مرحبا", startUs: "300000", endUs: "600000", confidence: 0.8 },
                { text: "Hello", startUs: "700000", endUs: "1200000", confidence: 0.9 },
              ],
            },
          ],
        },
      },
    },
  });
  await pool.query(
    "INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)",
    [second, project, secondSha, JSON.stringify(secondDoc)],
  );
  // A fresh Timeline from the first source; the second source gets its own video track.
  const created = await post(`/${project}/timelines`, { mediaAssetId: source });
  assert.equal(created.status, 201);
  const timeline = ((await created.json()) as EditorView).timeline.id;
  const loaded = await store.load(project, timeline);
  const snapshot = loaded.timeline.toSnapshot();
  const firstTrack = snapshot.tracks.find((t) => t.clips.some((c) => c.sourceId === source))!;
  const firstClip = firstTrack.clips.find((c) => c.sourceId === source)!;
  const trackId = newId();
  snapshot.sources.push({ id: second, kind: "video", durationUs: "2000000" });
  snapshot.tracks.push({
    ...structuredClone(firstTrack),
    id: trackId,
    transitions: [],
    clips: [{ ...structuredClone(firstClip), id: newId(), trackId, sourceId: second, effects: [] }],
  });
  await store.save(owner, Timeline.restore(snapshot), loaded.stateSha256);
  const route = `/${project}/timelines/${timeline}/captions`;
  const hash = async () =>
    (await pool.query("SELECT state_sha256 FROM editing_timelines WHERE id=$1", [timeline])).rows[0]
      .state_sha256 as string;
  const receipts = async () =>
    (
      await pool.query(
        "SELECT id,status,result_sha256 FROM editing_caption_commands WHERE timeline_id=$1 ORDER BY id",
        [timeline],
      )
    ).rows;
  const unchanged = async (action: () => Promise<void>) => {
    const before = { sha: await hash(), receipts: await receipts() };
    await action();
    assert.deepEqual({ sha: await hash(), receipts: await receipts() }, before);
  };
  const commandOf = async (requestId: string) =>
    (await pool.query("SELECT id FROM editing_caption_commands WHERE request_id=$1", [requestId]))
      .rows[0].id as string;
  const target = async (actor: UserId, path = route) => {
    const response = await fetch(base + path + "/undo-target", { headers: await headers(actor) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  // The answer is bound to the revision it reports and never names an actor.
  const expectTarget = async (actor: UserId, commandId: string | null) => {
    const answer = await target(actor);
    assert.equal(answer.status, 200);
    assert.deepEqual(Object.keys(answer.body).sort(), ["commandId", "stateSha256"]);
    assert.deepEqual(answer.body, { stateSha256: await hash(), commandId });
    for (const id of [owner, editor, viewer, stranger])
      assert.equal(JSON.stringify(answer.body).includes(id), false);
  };
  const addCaption = async (actor: UserId, asset: string, stateSha256: string) => {
    const evidence = await fetch(base + route + `/sources/${asset}`, {
      headers: await headers(actor),
    });
    assert.equal(evidence.status, 200);
    const requestId = newId();
    const response = await post(
      route,
      {
        ...((await evidence.json()) as Record<string, unknown>),
        stateSha256,
        requestId,
        style: DEFAULT_CAPTION_STYLE,
      },
      actor,
    );
    return { requestId, response };
  };
  const view = async (response: Response) => (await response.json()) as EditorView;

  const h0 = await hash();
  await expectTarget(owner, null);
  await expectTarget(editor, null);

  // A edits.
  const a1 = await addCaption(owner, source, h0);
  assert.equal(a1.response.status, 201);
  const hA1 = (await view(a1.response)).stateSha256,
    cA1 = await commandOf(a1.requestId);
  await expectTarget(owner, cA1);
  await expectTarget(editor, null);
  await expectTarget(viewer, null);
  assert.equal((await target(stranger)).status, 404);

  // B edits. Both see one shared history; only B may undo B.
  const b1 = await addCaption(editor, second, hA1);
  assert.equal(b1.response.status, 201);
  const hB1 = (await view(b1.response)).stateSha256,
    cB1 = await commandOf(b1.requestId);
  for (const actor of [owner, editor, viewer]) {
    const history = await fetch(base + route + "/history", { headers: await headers(actor) });
    assert.equal(history.status, 200);
    const list = (await history.json()) as { id: string; status: string }[];
    assert.deepEqual(
      list.map((r) => [r.id, r.status]),
      [
        [cB1, "committed"],
        [cA1, "committed"],
      ],
    );
    for (const id of [owner, editor]) assert.equal(JSON.stringify(list).includes(id), false);
  }
  await expectTarget(owner, null);
  await expectTarget(editor, cB1);

  // A can neither undo B's command nor apply A's own stale inverse; nothing changes.
  await unchanged(async () => {
    assert.equal((await post(route + `/${cB1}/undo`, { stateSha256: hB1 }, owner)).status, 409);
    assert.equal((await post(route + `/${cA1}/undo`, { stateSha256: hB1 }, owner)).status, 409);
    assert.equal((await post(route + `/${cA1}/undo`, { stateSha256: hA1 }, owner)).status, 409);
    assert.equal((await post(route + `/${cB1}/undo`, { stateSha256: hB1 }, viewer)).status, 404);
  });

  // A demoted editor loses eligibility without losing the shared history.
  await pool.query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id=$1 AND user_id=$2",
    [project, editor],
  );
  try {
    await expectTarget(editor, null);
  } finally {
    await pool.query(
      "UPDATE project_memberships SET role='editor' WHERE project_id=$1 AND user_id=$2",
      [project, editor],
    );
  }
  await expectTarget(editor, cB1);

  // B undoes; eligibility is recomputed from the actual hash, not from history order.
  const undoneB = await post(route + `/${cB1}/undo`, { stateSha256: hB1 }, editor);
  assert.equal(undoneB.status, 201);
  assert.equal((await view(undoneB)).stateSha256, hA1);
  await expectTarget(owner, cA1);
  await expectTarget(editor, null);
  // Repeated undo is refused and changes nothing.
  await unchanged(async () => {
    for (const stateSha256 of [hA1, hB1])
      assert.equal((await post(route + `/${cB1}/undo`, { stateSha256 }, editor)).status, 409);
  });

  // Concurrent undo of the same eligible command: exactly one wins.
  const racedUndo = await Promise.all(
    [0, 1].map(() => post(route + `/${cA1}/undo`, { stateSha256: hA1 }, owner)),
  );
  assert.deepEqual(racedUndo.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await hash(), h0);
  await expectTarget(owner, null);
  await expectTarget(editor, null);

  // Concurrent edits by both editors on one revision: the loser is fenced and not eligible.
  const raced = await Promise.all([addCaption(owner, source, h0), addCaption(editor, second, h0)]);
  assert.deepEqual(raced.map((r) => r.response.status).sort(), [201, 409]);
  const winnerIndex = raced.findIndex((r) => r.response.status === 201);
  const actors = [owner, editor] as const,
    assets = [source, second] as const;
  const winner = actors[winnerIndex]!,
    loser = actors[1 - winnerIndex]!;
  const hW = (await view(raced[winnerIndex]!.response)).stateSha256,
    cW = await commandOf(raced[winnerIndex]!.requestId);
  assert.equal(await hash(), hW);
  await expectTarget(winner, cW);
  await expectTarget(loser, null);
  const retry = await addCaption(loser, assets[1 - winnerIndex]!, hW);
  assert.equal(retry.response.status, 201);
  const hL = (await view(retry.response)).stateSha256,
    cL = await commandOf(retry.requestId);
  await expectTarget(loser, cL);
  await expectTarget(winner, null);

  // More than 100 newer entries: A's eligible command is outside the shared history page.
  const captionOf = async (actor: UserId) =>
    (await store.load(project, timeline)).timeline
      .toSnapshot()
      .captionsV1!.find((c) => c.createdBy === actor)!;
  const aStyleRequest = newId();
  const aStyle = await post(
    route + `/${(await captionOf(owner)).id}/style`,
    {
      stateSha256: hL,
      requestId: aStyleRequest,
      style: { ...DEFAULT_CAPTION_STYLE, highlight: "#00ff00" },
    },
    owner,
  );
  assert.equal(aStyle.status, 201);
  const hS = (await view(aStyle)).stateSha256,
    cA3 = await commandOf(aStyleRequest);
  const bCaption = await captionOf(editor);
  let lastNoop = "";
  for (let n = 0; n < 101; n += 1) {
    // B reapplies its current style: a real committed command that leaves the hash unchanged.
    const requestId = newId();
    const response = await post(
      route + `/${bCaption.id}/style`,
      { stateSha256: hS, requestId, style: bCaption.style },
      editor,
    );
    assert.equal(response.status, 201);
    assert.equal((await view(response)).stateSha256, hS);
    lastNoop = requestId;
  }
  const page = (await (
    await fetch(base + route + "/history", { headers: await headers(owner) })
  ).json()) as { id: string }[];
  assert.equal(page.length, 100);
  assert.equal(
    page.some((r) => r.id === cA3),
    false,
  );
  await expectTarget(owner, cA3);
  await expectTarget(editor, await commandOf(lastNoop));
  const undoneA = await post(route + `/${cA3}/undo`, { stateSha256: hS }, owner);
  assert.equal(undoneA.status, 201);
  assert.equal((await view(undoneA)).stateSha256, hL);
  // Back at hL: the retried command is eligible again for its own actor only.
  await expectTarget(loser, cL);
  await expectTarget(winner, null);

  // Another project never selects this Timeline's receipts.
  assert.equal((await target(stranger, `/${other}/timelines/${timeline}/captions`)).status, 404);
  assert.equal((await target(owner, `/${other}/timelines/${timeline}/captions`)).status, 404);
  await pool.query(
    "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,'editor',1)",
    [other, owner],
  );
  try {
    assert.equal((await target(owner, `/${other}/timelines/${timeline}/captions`)).status, 404);
  } finally {
    await pool.query("DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2", [
      other,
      owner,
    ]);
  }
}
