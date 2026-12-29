/** Reviewed silence removal over HTTP on real PostgreSQL: pins, permissions, receipts and undo. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import {
  MediaAsset,
  createUuidV7,
  frameRate,
  instant,
  mediaAssetId,
  projectId,
  userId,
} from "@editagent/domain";
import { PostgresAnalysis, type AnalysisDocument } from "@editagent/analysis-core";
import { GetMediaDetails } from "./application/media-details.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { TimelineEditor } from "./application/timeline-editor.js";
import { TimelineSilence } from "./application/timeline-silence.js";
import { createApiApplication } from "./create-api-application.js";
import { issueSessionAccess } from "./fixtures/access-session.js";
import { SOURCE_SHA, silenceDocument } from "./fixtures/silence-timeline.js";
import { JwtSessionTokens } from "./infrastructure/jwt-session-tokens.js";
import { applyMigrations } from "./infrastructure/migrate.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { PostgresRefreshSessionRepository } from "./infrastructure/postgres-identity-repository.js";
import { PostgresMediaAssetRepository } from "./infrastructure/postgres-media-repository.js";
import { PostgresProjectRepository } from "./infrastructure/postgres-project-repository.js";
import { PostgresSilenceEdits } from "./infrastructure/postgres-silence-edits.js";
import { PostgresTimelineStore } from "./infrastructure/postgres-timeline-store.js";
import { timelineProposals } from "./infrastructure/timeline-proposals.js";
import { authenticateRequest } from "./presentation/authenticate-request.js";
import { requireCookieCsrf } from "./presentation/csrf.js";

type EditorView = Awaited<ReturnType<TimelineEditor["read"]>>;
type Proposal = Awaited<ReturnType<TimelineSilence["propose"]>>;
type Applied = Awaited<ReturnType<TimelineSilence["apply"]>>;
type History = Awaited<ReturnType<TimelineSilence["history"]>>;

test(
  "a creator confirms proposed silences as one audited edit, and undo restores the timeline",
  { timeout: 120_000 },
  async () => {
    const newId = () => createUuidV7(Date.now(), randomBytes(10)),
      now = () => instant(BigInt(Date.now()));
    const adminUrl =
        process.env["DATABASE_URL"] ??
        "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent",
      name = `editagent_silence_${process.pid}`,
      url = new URL(adminUrl);
    url.pathname = "/" + name;
    const admin = new Pool({ connectionString: adminUrl }),
      pool = new Pool({ connectionString: url.href });
    const projects = new PostgresProjectRepository(pool),
      media = new PostgresMediaAssetRepository(pool),
      store = new PostgresTimelineStore(pool),
      objects = new MemoryObjectStorage(),
      tokens = new JwtSessionTokens("silence-integration-signing-key-32chars"),
      sessions = new PostgresRefreshSessionRepository(pool);
    const [owner, editor, viewer, stranger] = [newId(), newId(), newId(), newId()].map((v) =>
        userId(v),
      ) as [
        ReturnType<typeof userId>,
        ReturnType<typeof userId>,
        ReturnType<typeof userId>,
        ReturnType<typeof userId>,
      ],
      project = projectId(newId()),
      other = projectId(newId()),
      source = mediaAssetId(newId());
    const app = await createApiApplication(
      {
        editor: new TimelineEditor(
          projects,
          new GetMediaDetails(projects, media),
          store,
          timelineProposals(pool, store),
          { now },
          newId,
        ),
        timelineSilence: new TimelineSilence(
          projects,
          store,
          new PostgresSilenceEdits(pool),
          newId,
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
      for (const actor of [owner, editor, viewer, stranger])
        await pool.query(
          "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$test-fixture',1,1)",
          [actor, actor + "@example.test"],
        );
      for (const id of [project, other])
        await pool.query(
          "INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'silence fixture',1,1)",
          [id],
        );
      for (const [where, actor, role] of [
        [project, owner, "owner"],
        [project, editor, "editor"],
        [project, viewer, "viewer"],
        [other, stranger, "owner"],
      ])
        await pool.query(
          "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,$3,1)",
          [where, actor, role],
        );
      const uploaded = MediaAsset.createUploaded({
        id: source,
        projectId: project,
        createdAt: now(),
        displayFilename: "fixture.mp4",
        mimeType: "video/mp4",
        byteSize: 100,
        contentSha256: SOURCE_SHA,
      });
      await media.save(uploaded);
      await media.saveInspection(
        uploaded.recordInspection(
          {
            container: "mp4",
            videoCodec: "h264",
            audioCodec: "aac",
            width: 640,
            height: 360,
            displayWidth: 640,
            displayHeight: 360,
            rotation: 0,
            frameRate: frameRate(25n, 1n),
            frameRateMode: "constant",
            duration: 10_000_000n,
            colorSpace: null,
            audioChannels: 2,
            sampleRate: 48000,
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
        [source, "c".repeat(64)],
      );
      await app.listen(0, "127.0.0.1");
      const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/projects`;
      const headers = async (actor: typeof owner) => ({
        "content-type": "application/json",
        cookie: `editagent_access=${(await issueSessionAccess(tokens, sessions, actor, now())).token}; editagent_csrf=fixture-csrf`,
        "x-editagent-csrf": "fixture-csrf",
      });
      const get = async (route: string, actor = owner) =>
        fetch(base + route, { headers: await headers(actor) });
      const post = async (route: string, body: object, actor = owner) =>
        fetch(base + route, {
          method: "POST",
          headers: await headers(actor),
          body: JSON.stringify(body),
        });
      const code = async (response: Response) =>
        [response.status, ((await response.json()) as { code?: string }).code] as const;

      const initial = (await (
          await post(`/${project}/timelines`, { mediaAssetId: source })
        ).json()) as EditorView,
        timeline = initial.timeline.id,
        clip = initial.timeline.tracks[0]!.clips[0]!.id,
        route = `/${project}/timelines/${timeline}/silence-removals`,
        proposalRoute = `${route}/proposal?clipId=${clip}`;
      const state = async () => (await store.load(project, timeline)).stateSha256;

      assert.deepEqual(await code(await get(proposalRoute)), [409, "analysis_unavailable"]);
      const saveAnalysis = (document: AnalysisDocument) =>
        pool.query(
          `INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)
           ON CONFLICT(media_asset_id) DO UPDATE SET document=EXCLUDED.document`,
          [source, project, SOURCE_SHA, JSON.stringify(document)],
        );
      await saveAnalysis(silenceDocument({ asset: source, transcript: "not_available" }));
      assert.deepEqual(await code(await get(proposalRoute)), [409, "transcript_unavailable"]);
      await saveAnalysis(silenceDocument({ asset: source }));

      const response = await get(proposalRoute);
      assert.equal(response.status, 200);
      const proposal = (await response.json()) as Proposal;
      assert.deepEqual(await (await get(proposalRoute, viewer)).json(), proposal);
      assert.equal(proposal.cuts.length, 3);
      assert.equal(proposal.stateSha256, initial.stateSha256);
      assert.equal(await state(), initial.stateSha256);
      assert.equal((await get(proposalRoute, stranger)).status, 404);
      assert.equal((await get(`${proposalRoute}&paddingUs=49999`)).status, 400);

      const ids = proposal.cuts.map((c) => c.id) as [string, string, string],
        body = {
          requestId: newId(),
          stateSha256: proposal.stateSha256,
          analysisSha256: proposal.analysisSha256,
          clipId: clip,
          paddingUs: proposal.paddingUs,
          confirmedIds: [ids[0], ids[2]],
        };
      const noCsrf: Record<string, string> = await headers(owner);
      delete noCsrf["x-editagent-csrf"];
      assert.equal(
        (
          await fetch(base + route, {
            method: "POST",
            headers: noCsrf,
            body: JSON.stringify(body),
          })
        ).status,
        403,
      );
      assert.equal((await post(route, body, viewer)).status, 403);
      assert.equal((await post(route, body, stranger)).status, 404);
      assert.equal(
        (await post(`/${other}/timelines/${timeline}/silence-removals`, body, stranger)).status,
        404,
      );
      for (const change of [
        { confirmedIds: ["f".repeat(64)] },
        { paddingUs: "200000" },
        { ranges: [{ startUs: "0", endUs: "1000000" }] },
      ])
        assert.equal((await post(route, { ...body, ...change })).status, 400);
      for (const change of [{ stateSha256: "e".repeat(64) }, { analysisSha256: "e".repeat(64) }])
        assert.deepEqual(await code(await post(route, { ...body, ...change })), [
          409,
          "stale_proposal",
        ]);
      // A new analysis after the review makes it stale, although the timeline is the same.
      await saveAnalysis(silenceDocument({ asset: source, words: [[4_200_000, 5_800_000]] }));
      assert.deepEqual(await code(await post(route, body)), [409, "stale_proposal"]);
      // The reviewed analysis with its recorded hash gives the same proposal.
      await saveAnalysis(silenceDocument({ asset: source }));
      assert.equal(await new PostgresAnalysis(pool).recordMissingHashes(), 1);
      assert.deepEqual(await (await get(proposalRoute)).json(), proposal);
      // That hash does not hide a document that was changed behind the trigger.
      await pool.query("ALTER TABLE media_analyses DISABLE TRIGGER media_analysis_hash_fence");
      await saveAnalysis(silenceDocument({ asset: source, words: [[4_200_000, 5_800_000]] }));
      await pool.query("ALTER TABLE media_analyses ENABLE TRIGGER media_analysis_hash_fence");
      assert.deepEqual(await code(await post(route, body)), [409, "stale_proposal"]);
      await saveAnalysis(silenceDocument({ asset: source }));
      assert.equal(await state(), initial.stateSha256);
      assert.equal((await pool.query("SELECT 1 FROM editing_silence_commands")).rowCount, 0);

      // The same request twice at once is one edit.
      const twice = await Promise.all([post(route, body, editor), post(route, body, editor)]);
      assert.deepEqual(
        twice.map((r) => r.status),
        [200, 200],
      );
      const [applied, repeated] = (await Promise.all(twice.map((r) => r.json()))) as [
        Applied,
        Applied,
      ];
      assert.deepEqual(repeated, applied);
      assert.equal(applied.cutCount, 2);
      assert.equal(applied.removedUs, "2640000");
      assert.equal(applied.timeline.composition.durationUs, "7360000");
      assert.equal(await state(), applied.stateSha256);
      assert.deepEqual(await code(await post(route, { ...body, confirmedIds: [ids[0]] }, editor)), [
        409,
        "request_reused",
      ]);
      // Another editor's confirmation of the reviewed version is stale now.
      assert.deepEqual(await code(await post(route, { ...body, requestId: newId() })), [
        409,
        "stale_proposal",
      ]);
      const audit = (
        await pool.query(
          `SELECT actor_id,basis_sha256,result_sha256,status,confirmation,command->>'type' AS type,
             created_at > now() - interval '5 minutes' AS recent FROM editing_silence_commands`,
        )
      ).rows;
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actor_id, editor);
      assert.equal(audit[0].type, "RemoveRanges");
      assert.equal(audit[0].recent, true);
      assert.equal(audit[0].basis_sha256, initial.stateSha256);
      assert.equal(audit[0].result_sha256, applied.stateSha256);
      assert.equal(audit[0].confirmation.mode, "creator-reviewed");
      assert.equal(audit[0].confirmation.analysisSha256, proposal.analysisSha256);
      assert.deepEqual(
        audit[0].confirmation.cuts.map((c: { id: string }) => c.id),
        [ids[0], ids[2]],
      );
      // No tool execution stands behind the edit, so no agent path can either.
      assert.equal((await pool.query("SELECT 1 FROM tool_executions")).rowCount, 0);

      const history = async (actor: typeof owner) =>
        (await (await get(route, actor)).json()) as History;
      assert.equal((await history(editor))[0]!.undoable, true);
      assert.equal((await history(owner))[0]!.undoable, false);
      assert.equal(JSON.stringify(await history(viewer)).includes(editor), false);
      assert.equal((await get(route, stranger)).status, 404);

      const undo = (stateSha256: string, actor: typeof owner) =>
        post(`${route}/${applied.commandId}/undo`, { stateSha256 }, actor);
      assert.equal((await undo(applied.stateSha256, viewer)).status, 403);
      assert.deepEqual(await code(await undo(applied.stateSha256, owner)), [409, "not_undoable"]);
      assert.deepEqual(await code(await undo(initial.stateSha256, editor)), [409, "not_undoable"]);
      const undone = await undo(applied.stateSha256, editor);
      assert.equal(undone.status, 200);
      assert.deepEqual(await undone.json(), initial);
      assert.equal(await state(), initial.stateSha256);
      assert.deepEqual(await code(await undo(initial.stateSha256, editor)), [409, "not_undoable"]);
      assert.equal((await history(editor))[0]!.status, "undone");
      assert.deepEqual(await code(await post(route, body, editor)), [409, "request_reused"]);
    } finally {
      await app.close();
      await pool.end();
      if (created) await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    }
  },
);
