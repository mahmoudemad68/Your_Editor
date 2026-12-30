/** US-417 over HTTP on real PostgreSQL: versions by users and an agent run, undo, redo, restore. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { PostgresAgentRuns, executeAgentTool, newAgentId } from "@editagent/agent-core";
import {
  DEFAULT_CAPTION_STYLE,
  MediaAsset,
  Timeline,
  createUuidV7,
  frameRate,
  instant,
  mediaAssetId,
  projectId,
  replay,
  restoreCommand,
  userId,
  type EditCommand,
  type TimelineSnapshot,
  type UserId,
} from "@editagent/domain";
import {
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  ToolExecutor,
  ToolRegistry,
  canonicalJson,
  contentHash,
  registerEditingTools,
} from "@editagent/tool-sdk";
import { GetMediaDetails } from "./application/media-details.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { TimelineCaptions } from "./application/timeline-captions.js";
import { TimelineEditor } from "./application/timeline-editor.js";
import { TimelineSilence } from "./application/timeline-silence.js";
import { TimelineStateExpired, TimelineVersions } from "./application/timeline-versions.js";
import { createApiApplication } from "./create-api-application.js";
import { atBalanced } from "./fixtures/run-executor.test.js";
import { issueSessionAccess } from "./fixtures/access-session.js";
import {
  SOURCE_SHA,
  fixtureId,
  silenceDocument,
  silenceTimeline,
} from "./fixtures/silence-timeline.js";
import { JwtSessionTokens } from "./infrastructure/jwt-session-tokens.js";
import { applyMigrations } from "./infrastructure/migrate.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { PostgresCaptionEdits } from "./infrastructure/postgres-caption-edits.js";
import { PostgresRefreshSessionRepository } from "./infrastructure/postgres-identity-repository.js";
import { PostgresMediaAssetRepository } from "./infrastructure/postgres-media-repository.js";
import { PostgresProjectRepository } from "./infrastructure/postgres-project-repository.js";
import { PostgresSilenceEdits } from "./infrastructure/postgres-silence-edits.js";
import { PostgresTimelineStore } from "./infrastructure/postgres-timeline-store.js";
import { PostgresTimelineVersions } from "./infrastructure/postgres-timeline-versions.js";
import { timelineProposals } from "./infrastructure/timeline-proposals.js";
import { authenticateRequest } from "./presentation/authenticate-request.js";
import { requireCookieCsrf } from "./presentation/csrf.js";

type EditorView = Awaited<ReturnType<TimelineEditor["read"]>>;
type History = Awaited<ReturnType<TimelineVersions["list"]>>;
type Version = Awaited<ReturnType<TimelineVersions["read"]>>;
type Diff = Awaited<ReturnType<TimelineVersions["diff"]>>;
type Moved = Awaited<ReturnType<TimelineVersions["move"]>>;
type Proposal = Awaited<ReturnType<TimelineSilence["propose"]>>;
type Applied = Awaited<ReturnType<TimelineSilence["apply"]>>;
type Receipts = Awaited<ReturnType<TimelineSilence["history"]>>;

const newId = () => createUuidV7(Date.now(), randomBytes(10)),
  now = () => instant(BigInt(Date.now()));

/** A database of its own, without migrations. */
async function withDatabase(label: string, work: (pool: Pool) => Promise<void>): Promise<void> {
  const adminUrl =
      process.env["DATABASE_URL"] ??
      "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent",
    name = `editagent_versions_${label}_${process.pid}`,
    url = new URL(adminUrl);
  url.pathname = "/" + name;
  const admin = new Pool({ connectionString: adminUrl });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const pool = new Pool({ connectionString: url.href });
    try {
      await work(pool);
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${name}`);
    }
  } finally {
    await admin.end();
  }
}
const addUser = (pool: Pool, id: string) =>
  pool.query(
    "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$test-fixture',1,1)",
    [id, id + "@example.test"],
  );
const addProject = (pool: Pool, id: string) =>
  pool.query(
    "INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'versions fixture',1,1)",
    [id],
  );

/** Every version with its state. */
const STATES =
  "editing_timeline_versions JOIN editing_timeline_snapshots USING(timeline_id,state_sha256)";

type World = Awaited<ReturnType<typeof world>>;
/** The Editor confirms the second proposed silence of `clip`. */
async function confirmSilence(w: World, route: string, clip: string): Promise<Applied> {
  const proposal = await w.answer<Proposal>(
    await w.get(`${route}/silence-removals/proposal?clipId=${clip}`, w.editor),
  );
  return w.answer<Applied>(
    await w.post(
      `${route}/silence-removals`,
      {
        requestId: newId(),
        stateSha256: proposal.stateSha256,
        analysisSha256: proposal.analysisSha256,
        clipId: clip,
        paddingUs: proposal.paddingUs,
        confirmedIds: [proposal.cuts[1]!.id],
      },
      w.editor,
    ),
  );
}
const addCaption = (w: World, route: string, stateSha256: string, actor: UserId) =>
  w.post(
    `${route}/captions`,
    {
      stateSha256,
      requestId: newId(),
      assetId: w.source,
      sourceSha256: SOURCE_SHA,
      analysisSha256: w.analysisSha256,
      style: DEFAULT_CAPTION_STYLE,
    },
    actor,
  );

/**
 * The real routes and adapters, one validated video, and its analysis with words and silences.
 * For the rate limit, `stepMs` passes with each undo, redo and restore.
 */
async function world(pool: Pool, stepMs = 2_000) {
  const pace = { at: Date.now(), stepMs };
  const projects = new PostgresProjectRepository(pool),
    media = new PostgresMediaAssetRepository(pool),
    store = new PostgresTimelineStore(pool),
    tokens = new JwtSessionTokens("versions-integration-signing-key-32chars"),
    sessions = new PostgresRefreshSessionRepository(pool),
    owner = userId(newId()),
    editor = userId(newId()),
    viewer = userId(newId()),
    stranger = userId(newId()),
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
      timelineCaptions: new TimelineCaptions(new PostgresCaptionEdits(pool)),
      timelineSilence: new TimelineSilence(projects, store, new PostgresSilenceEdits(pool), newId),
      timelineVersions: new TimelineVersions(projects, new PostgresTimelineVersions(pool), {
        now: () => instant(BigInt((pace.at += pace.stepMs))),
      }),
      projects,
      media,
      objects: new MemoryObjectStorage(),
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
  await applyMigrations(pool);
  for (const actor of [owner, editor, viewer, stranger]) await addUser(pool, actor);
  for (const id of [project, other]) await addProject(pool, id);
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
  const analysis = structuredClone(silenceDocument({ asset: source })),
    { transcript } = analysis.sections;
  assert.ok(transcript.status === "completed");
  // Captions accept the words of this model only.
  transcript.provenance.model = {
    name: "faster-whisper-small",
    version: "fixture-only",
    sha256: "d".repeat(64),
  };
  await pool.query(
    "INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)",
    [source, project, SOURCE_SHA, JSON.stringify(analysis)],
  );
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/projects`;
  const headers = async (actor: UserId): Promise<Record<string, string>> => ({
    "content-type": "application/json",
    cookie: `editagent_access=${(await issueSessionAccess(tokens, sessions, actor, now())).token}; editagent_csrf=fixture-csrf`,
    "x-editagent-csrf": "fixture-csrf",
  });
  const get = async (route: string, actor: UserId) =>
    fetch(base + route, { headers: await headers(actor) });
  const post = async (route: string, body: object, actor: UserId) =>
    fetch(base + route, {
      method: "POST",
      headers: await headers(actor),
      body: JSON.stringify(body),
    });
  const answer = async <T>(response: Response, status = 200): Promise<T> => {
    const text = await response.text();
    assert.equal(response.status, status, text);
    return JSON.parse(text) as T;
  };
  return {
    ...{ pool, store, owner, editor, viewer, stranger, project, other, source },
    ...{ analysisSha256: contentHash(analysis), base, headers, get, post, answer },
    pace,
    close: () => app.close(),
  };
}

test(
  "undo, redo and restore reproduce every version exactly, across agent and user changes",
  { timeout: 120_000 },
  () =>
    withDatabase("history", async (pool) => {
      const w = await world(pool);
      try {
        const { owner, editor, viewer, stranger, project, other, source, get, post, answer } = w;
        const created = await answer<EditorView>(
            await post(`/${project}/timelines`, { mediaAssetId: source }, owner),
            201,
          ),
          timeline = created.timeline.id,
          route = `/${project}/timelines/${timeline}`;
        const state = async () => (await w.store.load(project, timeline)).stateSha256;
        const history = async (actor: UserId) =>
          answer<History>(await get(`${route}/versions`, actor));
        const move = async (
          kind: "undo" | "redo" | `versions/${number}/restore`,
          actor: UserId,
          stateSha256?: string,
        ) => post(`${route}/${kind}`, { stateSha256: stateSha256 ?? (await state()) }, actor);
        const refused = async (response: Response) => [
          response.status,
          ((await response.json()) as { code?: string }).code,
        ];
        /** Exactly what PostgreSQL holds, as text. */
        const stored = async (version: number) =>
          (
            await pool.query<{ snapshot: string; state_sha256: string }>(
              `SELECT snapshot::text,state_sha256 FROM ${STATES} WHERE timeline_id=$1 AND version=$2`,
              [timeline, version],
            )
          ).rows[0]!;
        const current = async () =>
          (
            await pool.query<{ snapshot: string; state_sha256: string }>(
              "SELECT snapshot::text,state_sha256 FROM editing_timelines WHERE id=$1",
              [timeline],
            )
          ).rows[0]!;

        // 2: a caption and 3: a reviewed silence removal, both by the Editor.
        await answer(await addCaption(w, route, created.stateSha256, editor), 201);
        const clip = created.timeline.tracks[0]!.clips[0]!.id,
          silence = await confirmSilence(w, route, clip);
        // 4: a split by the Owner.
        const split = await answer<EditorView>(
          await post(
            `${route}/split`,
            { stateSha256: silence.stateSha256, clipId: clip, atUs: "1000000" },
            owner,
          ),
          201,
        );
        // 5 and 6: two steps of one real agent run.
        const runs = new PostgresAgentRuns(pool),
          run = await runs.start(
            owner,
            project,
            {
              idempotencyKey: newAgentId(),
              timelineId: timeline,
              stateSha256: split.stateSha256,
            },
            newAgentId(),
          ),
          lease = await runs.claim(run.id);
        assert.ok(lease);
        for (const next of ["Observing", "Planning", "Executing"] as const)
          await runs.move(lease, next);
        const authority = new PostgresToolAuthority(
            pool,
            async (p, id) => (await w.store.load(projectId(p), id)).timeline,
          ),
          executor = new ToolExecutor(
            registerEditingTools(new ToolRegistry(), authority),
            authority,
            new PostgresToolAuditRepository(pool, 1_000_000),
          );
        for (const [startUs, endUs] of [
          ["200000", "800000"],
          ["400000", "600000"],
        ])
          assert.ok(
            await executeAgentTool(
              runs,
              lease,
              atBalanced(executor),
              {
                name: "editing.trim-video",
                version: "1.0.0",
                callerId: owner,
                projectId: project,
                resource: { kind: "timeline", id: timeline },
                input: { clipId: clip, startUs, endUs },
              },
              new AbortController().signal,
            ),
          );
        await runs.move(lease, "Evaluating");
        await runs.move(lease, "Completed");

        // The record: who, what, and an exact copy of each state.
        let seen = await history(owner);
        const author = (kind: "user" | "agent", self: boolean) => ({
          kind,
          self,
          agentRunId: kind === "agent" ? run.id : null,
        });
        assert.deepEqual(
          seen.versions.map((v) => [v.version, v.kind, v.author, v.commands, v.sourceVersion]),
          [
            [6, "edit", author("agent", false), ["TrimClip"], null],
            [5, "edit", author("agent", false), ["TrimClip"], null],
            [4, "edit", author("user", true), ["SplitClip"], null],
            [3, "edit", author("user", false), ["RemoveRanges"], null],
            [2, "edit", author("user", false), ["AddTimedCaption"], null],
            [1, "created", author("user", true), [], null],
          ],
        );
        assert.equal(seen.currentVersion, 6);
        assert.equal(seen.stateSha256, await state());
        assert.deepEqual([seen.canUndo, seen.canRedo], [true, false]);
        assert.deepEqual(
          (
            await pool.query(
              "SELECT actor_id,agent_run_id FROM editing_timeline_versions WHERE timeline_id=$1 ORDER BY version",
              [timeline],
            )
          ).rows.map((r) => r.actor_id ?? r.agent_run_id),
          [owner, editor, editor, owner, run.id, run.id],
        );
        const log = (
          await pool.query<{
            version: number;
            snapshot: unknown;
            state_sha256: string;
            last_version: number;
            commands: EditCommand[];
            undo_version: number | null;
          }>(`SELECT * FROM ${STATES} WHERE timeline_id=$1 ORDER BY version`, [timeline])
        ).rows.map(({ last_version: _, ...row }) => row);
        for (const row of log) {
          assert.equal(contentHash(row.snapshot), row.state_sha256);
          if (row.undo_version === null) continue;
          // The stored commands alone lead from the version before to this one.
          const before = Timeline.restore(log[row.undo_version - 1]!.snapshot),
            schemaVersion = row.commands.some((c) => c.type === "RemoveRanges") ? "1.2.0" : "1.1.0",
            after = replay(before, { schemaVersion, timelineId: timeline, commands: row.commands });
          assert.equal(contentHash(after.toSnapshot()), row.state_sha256);
        }

        // Roles. Nothing below changes the timeline.
        const latest = await state();
        for (const path of ["versions", "versions/3", "versions/3/diff"]) {
          assert.equal((await get(`${route}/${path}`, viewer)).status, 200);
          assert.equal((await get(`${route}/${path}`, stranger)).status, 404);
          assert.equal(
            (await get(`/${other}/timelines/${timeline}/${path}`, stranger)).status,
            404,
          );
          assert.equal((await fetch(`${w.base}${route}/${path}`)).status, 401);
        }
        const viewed = await history(viewer);
        assert.deepEqual([viewed.canUndo, viewed.canRedo], [false, false]);
        for (const id of [owner, editor])
          assert.equal(JSON.stringify(viewed).includes(id), false, "names no member");
        const signedOut = { "content-type": "application/json" },
          noCsrf = await w.headers(owner);
        delete noCsrf["x-editagent-csrf"];
        for (const kind of ["undo", "redo", "versions/1/restore"] as const) {
          assert.equal((await move(kind, viewer)).status, 403);
          assert.equal((await move(kind, stranger)).status, 404);
          const body = JSON.stringify({ stateSha256: latest });
          assert.equal(
            (await post(`/${other}/timelines/${timeline}/${kind}`, JSON.parse(body), stranger))
              .status,
            404,
          );
          for (const [sent, status] of [
            [signedOut, 401],
            [noCsrf, 403],
          ] as const)
            assert.equal(
              (await fetch(`${w.base}${route}/${kind}`, { method: "POST", headers: sent, body }))
                .status,
              status,
            );
          // Another state than the current one.
          assert.deepEqual(await refused(await move(kind, owner, created.stateSha256)), [
            409,
            undefined,
          ]);
          assert.equal((await post(`${route}/${kind}`, {}, owner)).status, 400);
          assert.equal(
            (await post(`${route}/${kind}`, { stateSha256: latest, version: 1 }, owner)).status,
            400,
          );
        }
        assert.equal((await move("versions/7/restore", owner)).status, 404);
        for (const version of ["0", "-1", "1.5", "1e1", "9999999999", "x"])
          assert.equal((await get(`${route}/versions/${version}`, owner)).status, 400);
        assert.equal((await get(`${route}/versions?before=x`, owner)).status, 400);
        assert.equal((await get(`${route}/versions?limit=5`, owner)).status, 400);
        assert.equal(await state(), latest);
        assert.equal((await history(owner)).currentVersion, 6);

        // Reading and comparing.
        const third = await answer<Version>(await get(`${route}/versions/3`, viewer));
        assert.deepEqual(third.timeline, silence.timeline);
        assert.equal(third.stateSha256, silence.stateSha256);
        const diff = await answer<Diff>(await get(`${route}/versions/3/diff`, viewer));
        assert.deepEqual([diff.from, diff.to], [2, 3]);
        assert.deepEqual(diff.durationUs, {
          before: "10000000",
          after: silence.timeline.composition.durationUs,
        });
        assert.deepEqual(diff.clips, { added: 1, removed: 0, changed: 1 });
        const whole = await answer<Diff>(await get(`${route}/versions/3/diff?from=1`, viewer));
        assert.deepEqual(whole.captions, { added: 1, removed: 0, changed: 0 });
        assert.equal((await get(`${route}/versions/1/diff`, viewer)).status, 400);
        const page = await answer<History>(await get(`${route}/versions?before=3`, viewer));
        assert.deepEqual(
          page.versions.map((v) => v.version),
          [2, 1],
        );
        assert.equal(page.currentVersion, 6);

        // Undo in order: agent, agent, Owner. Each result is byte-equal to the earlier version.
        const undone = async (actor: UserId, target: number) => {
          const moved = await answer<Moved>(await move("undo", actor));
          assert.deepEqual(await current(), await stored(target));
          assert.deepEqual(await stored(moved.version), await stored(target));
          assert.equal(moved.stateSha256, (await stored(target)).state_sha256);
          assert.deepEqual(moved.timeline, log[target - 1]!.snapshot);
          return moved.version;
        };
        // Twice at once is one undo.
        const twice = await Promise.all([move("undo", owner, latest), move("undo", owner, latest)]);
        assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
        assert.deepEqual(await current(), await stored(5));
        await undone(owner, 4);
        assert.equal(await undone(owner, 3), 9);
        // The Editor's own reviewed edit: the same refusal as its own route gives.
        const personal = async (actor: UserId) =>
          (
            await post(
              `${route}/silence-removals/${silence.commandId}/undo`,
              { stateSha256: await state() },
              actor,
            )
          ).json();
        const refusal = await move("undo", owner);
        assert.equal(refusal.status, 409);
        assert.deepEqual(await refusal.json(), await personal(owner));
        assert.equal((await history(owner)).canUndo, false);
        assert.equal((await history(editor)).canUndo, true);
        const receipt = async () =>
          (await answer<Receipts>(await get(`${route}/silence-removals`, editor)))[0]!;
        assert.deepEqual(
          [(await receipt()).status, (await receipt()).undoable],
          ["committed", true],
        );
        await undone(editor, 2);
        assert.equal((await receipt()).status, "undone");
        assert.deepEqual(await refused(await move("undo", owner)), [409, "not_undoable"]);
        await undone(editor, 1);
        assert.deepEqual(await refused(await move("undo", editor)), [409, "nothing_to_undo"]);

        // Redo in order, again byte-equal.
        const redone = async (actor: UserId, target: number) => {
          await answer(await move("redo", actor));
          assert.deepEqual(await current(), await stored(target));
        };
        assert.deepEqual(await refused(await move("redo", owner)), [409, "not_redoable"]);
        assert.equal((await history(owner)).canRedo, false);
        await redone(editor, 2);
        await redone(editor, 3);
        assert.deepEqual(
          [(await receipt()).status, (await receipt()).undoable],
          ["committed", true],
        );
        // The silence route undoes the same edit, and the history follows it.
        await personal(editor);
        assert.deepEqual(await current(), await stored(2));
        seen = await history(editor);
        assert.deepEqual(
          [seen.versions[0]!.kind, seen.versions[0]!.sourceVersion, seen.canRedo],
          ["undo", 2, true],
        );
        await redone(editor, 3);
        await redone(owner, 4);
        await redone(owner, 5);
        await redone(owner, 6);
        assert.deepEqual(await refused(await move("redo", owner)), [409, "nothing_to_redo"]);
        assert.equal(await state(), latest);
        assert.deepEqual((await history(owner)).versions[0]!.sourceVersion, 6);

        // Restore is a new version. It ends the redo branch, and it can be undone itself.
        await undone(owner, 5);
        const count = (await history(owner)).currentVersion,
          restored = await answer<Moved>(await move("versions/3/restore", owner));
        assert.equal(restored.version, count + 1);
        assert.deepEqual(await current(), await stored(3));
        seen = await history(owner);
        assert.deepEqual(
          [seen.currentVersion, seen.versions[0]!.kind, seen.versions[0]!.sourceVersion],
          [count + 1, "restore", 3],
        );
        assert.deepEqual([seen.canUndo, seen.canRedo], [true, false]);
        // The state that is already current saves nothing.
        const same = await answer<Moved>(await move("versions/3/restore", owner));
        assert.equal(same.version, count + 1);
        assert.equal((await history(owner)).currentVersion, count + 1);
        await undone(owner, 5);
        await redone(owner, 3);

        // The silence route accepts the restored result of its edit, although the edit is not on
        // top of the undo stack now. The state returns as a change of its own.
        await personal(editor);
        assert.deepEqual(await current(), await stored(2));
        seen = await history(editor);
        assert.equal(seen.versions[0]!.kind, "restore");
        assert.deepEqual(await stored(seen.versions[0]!.sourceVersion!), await stored(2));
        await undone(editor, 3);

        // A new edit after an undo ends the redo branch. This redo would withdraw the Editor's cut.
        assert.equal((await history(owner)).canRedo, false);
        assert.equal((await history(editor)).canRedo, true);
        const fresh = await w.store.load(project, timeline);
        await answer(
          await post(
            `${route}/trim`,
            {
              stateSha256: fresh.stateSha256,
              clipId: clip,
              startUs: "200000",
              endUs: "1000000",
            },
            owner,
          ),
          201,
        );
        seen = await history(owner);
        assert.deepEqual([seen.versions[0]!.commands, seen.canRedo], [["TrimClip"], false]);

        // The first six versions are what they were, and the database refuses to change one.
        assert.deepEqual(
          (
            await pool.query(
              `SELECT * FROM ${STATES} WHERE timeline_id=$1 AND version<=6 ORDER BY version`,
              [timeline],
            )
          ).rows.map(({ last_version: _, ...row }) => row),
          log,
        );
        for (const change of [
          "UPDATE editing_timeline_versions SET actor_id=NULL,author_kind='system' WHERE version=1",
          "DELETE FROM editing_timeline_versions WHERE version=3",
          "UPDATE editing_timeline_snapshots SET snapshot='{}'",
          "DELETE FROM editing_timeline_snapshots",
        ])
          await assert.rejects(pool.query(change), { code: "23514", message: /immutable/ });
      } finally {
        await w.close();
      }
    }),
);

test(
  "a timeline from before the migration starts its history with its current state",
  { timeout: 60_000 },
  () =>
    withDatabase("backfill", async (pool) => {
      const migrations = path.resolve(__dirname, "../migrations"),
        older = await mkdtemp(path.join(tmpdir(), "editagent-migrations-"));
      try {
        for (const file of await readdir(migrations))
          if (file < "0034") await copyFile(path.join(migrations, file), path.join(older, file));
        await applyMigrations(pool, older);
        const { timeline, stateSha256 } = silenceTimeline(),
          insert =
            "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)";
        await addProject(pool, timeline.projectId);
        await pool.query(insert, [
          timeline.id,
          timeline.projectId,
          JSON.stringify(timeline.toSnapshot()),
          stateSha256,
        ]);
        assert.ok((await applyMigrations(pool)).includes("0034_timeline_versions.sql"));
        const versions = new PostgresTimelineVersions(pool),
          project = projectId(timeline.projectId),
          found = await versions.history(project, timeline.id, null, 10);
        assert.equal(found!.versions.length, 1);
        assert.deepEqual(
          [found!.versions[0]!.kind, found!.versions[0]!.author, found!.undo, found!.redo],
          ["created", { kind: "system" }, null, null],
        );
        const first = await versions.read(project, timeline.id, 1);
        assert.deepEqual(first!.timeline.toSnapshot(), timeline.toSnapshot());
        // A writer that names nobody is recorded as such, not refused and not guessed.
        const changed = silenceTimeline((s) => {
          s.tracks[0]!.clips[0]!.volumeDb = -3;
        });
        await pool.query(
          "UPDATE editing_timelines SET snapshot=$2::jsonb,state_sha256=$3 WHERE id=$1",
          [timeline.id, JSON.stringify(changed.timeline.toSnapshot()), changed.stateSha256],
        );
        const after = await versions.history(project, timeline.id, null, 10);
        assert.deepEqual(
          after!.versions.map((v) => [v.version, v.kind, v.author.kind]),
          [
            [2, "edit", "system"],
            [1, "created", "system"],
          ],
        );
      } finally {
        await rm(older, { recursive: true, force: true });
      }
    }),
);

test(
  "no undo, redo or restore reverts or repeats another user's personal edit (QA-208-1)",
  { timeout: 120_000 },
  () =>
    withDatabase("personal", async (pool) => {
      const w = await world(pool);
      try {
        const { owner, editor, project, source, get, post, answer } = w;
        const created = await answer<EditorView>(
            await post(`/${project}/timelines`, { mediaAssetId: source }, owner),
            201,
          ),
          timeline = created.timeline.id,
          route = `/${project}/timelines/${timeline}`,
          clip = created.timeline.tracks[0]!.clips[0]!.id;
        const load = () => w.store.load(project, timeline);
        const receipts = async () =>
          (
            await pool.query<{ kind: string; status: string; undone_at: Date | null }>(
              `SELECT 'caption' AS kind,status,NULL::timestamptz AS undone_at
                 FROM editing_caption_commands WHERE timeline_id=$1
               UNION ALL SELECT 'silence',status,undone_at
                 FROM editing_silence_commands WHERE timeline_id=$1 ORDER BY kind`,
              [timeline],
            )
          ).rows;
        /** The receipts say what the timeline shows: the caption track and the shorter duration. */
        const consistent = async () => {
          const shown = (await load()).timeline.toSnapshot(),
            effect: Record<string, boolean> = {
              caption: (shown.captionsV1 ?? []).length > 0,
              silence: shown.composition.durationUs !== "10000000",
            };
          for (const { kind, status, undone_at } of await receipts()) {
            assert.equal(status, effect[kind] ? "committed" : "undone", kind);
            if (kind === "silence") assert.equal(undone_at !== null, status === "undone");
          }
        };
        type Kind = "undo" | "redo" | `versions/${number}/restore`;
        const move = async (kind: Kind, actor: UserId) =>
          post(`${route}/${kind}`, { stateSha256: (await load()).stateSha256 }, actor);
        const moved = async (kind: Kind, actor: UserId) => {
          const { version } = await answer<Moved>(await move(kind, actor));
          await consistent();
          return version;
        };
        const everything = async () => [
          await load(),
          await receipts(),
          (
            await pool.query(
              "SELECT count(*) FROM editing_timeline_versions WHERE timeline_id=$1",
              [timeline],
            )
          ).rows,
        ];
        const refused = async (kind: Kind, actor: UserId, code: string) => {
          const before = await everything(),
            response = await move(kind, actor),
            body = (await response.json()) as { code?: string };
          assert.deepEqual([response.status, body.code], [409, code], kind);
          assert.equal(JSON.stringify(body).includes(editor), false, "names no member");
          assert.deepEqual(await everything(), before);
        };
        const open = async (actor: UserId) => {
          const seen = await answer<History>(await get(`${route}/versions`, actor));
          return [seen.canUndo, seen.canRedo];
        };

        // The report: version 2 is a cut that the Editor confirmed.
        await confirmSilence(w, route, clip);
        await refused("undo", owner, "not_undoable");
        await refused("versions/1/restore", owner, "not_undoable");
        await moved("undo", editor);
        await refused("redo", owner, "not_redoable");
        await refused("versions/2/restore", owner, "not_redoable");

        // The Editor may restore in both directions. Undoing or redoing such a restore would revert
        // or repeat the same edit, so it stays with the Editor too.
        assert.equal(await moved("versions/2/restore", editor), 4);
        assert.deepEqual(
          [await open(owner), await open(editor)],
          [
            [false, false],
            [true, false],
          ],
        );
        await refused("undo", owner, "not_undoable");
        assert.equal(await moved("versions/1/restore", editor), 5);
        await refused("undo", owner, "not_undoable");
        await moved("undo", editor);
        await moved("undo", editor);
        await refused("redo", owner, "not_redoable");
        assert.deepEqual(
          [await open(owner), await open(editor)],
          [
            [false, false],
            [false, true],
          ],
        );
        const cut = await moved("redo", editor);

        // Edits of other kinds on top do not hide it, and a restore over only those is free.
        await answer(
          await post(
            `${route}/split`,
            { stateSha256: (await load()).stateSha256, clipId: clip, atUs: "1000000" },
            owner,
          ),
          201,
        );
        const split = cut + 1;
        await refused("versions/1/restore", owner, "not_undoable");
        await moved(`versions/${cut}/restore`, owner);
        await moved(`versions/${split}/restore`, editor);
        await moved("undo", owner);
        await moved("redo", owner);

        // The Owner's own caption is as personal: now neither of them can go back to version 1.
        await answer(await addCaption(w, route, (await load()).stateSha256, owner), 201);
        await consistent();
        await refused("versions/1/restore", owner, "not_undoable");
        await refused("versions/1/restore", editor, "not_undoable");
        await refused(`versions/${split}/restore`, editor, "not_undoable");
        await moved(`versions/${split}/restore`, owner);
        await moved("versions/1/restore", editor);
        // That version has a personal edit of each, so neither may bring it back.
        const captioned = split + 5;
        await refused(`versions/${captioned}/restore`, owner, "not_redoable");
        await refused(`versions/${captioned}/restore`, editor, "not_redoable");
      } finally {
        await w.close();
      }
    }),
);

test("personal edits from before the migration keep their guard", { timeout: 60_000 }, () =>
  withDatabase("personal_backfill", async (pool) => {
    const migrations = path.resolve(__dirname, "../migrations"),
      older = await mkdtemp(path.join(tmpdir(), "editagent-migrations-"));
    try {
      for (const file of await readdir(migrations))
        if (file < "0034") await copyFile(path.join(migrations, file), path.join(older, file));
      await applyMigrations(pool, older);
      const before = silenceTimeline(),
        after = silenceTimeline((s) => {
          s.tracks[0]!.clips[0]!.volumeDb = -3;
        }),
        { timeline } = before,
        project = projectId(timeline.projectId),
        owner = userId(newId()),
        editor = userId(newId()),
        command = newId();
      await addProject(pool, project);
      for (const [actor, role] of [
        [owner, "owner"],
        [editor, "editor"],
      ] as const) {
        await addUser(pool, actor);
        await pool.query(
          "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,$3,1)",
          [project, actor, role],
        );
      }
      await pool.query(
        "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)",
        [timeline.id, project, JSON.stringify(after.timeline.toSnapshot()), after.stateSha256],
      );
      // Stands for any committed edit of the Editor: only its two states matter here.
      await pool.query(
        `INSERT INTO editing_silence_commands(id,project_id,timeline_id,actor_id,request_id,
             input_sha256,basis_sha256,result_sha256,confirmation,command,inverse)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{"mode":"creator-reviewed","cuts":[]}',
             '{"type":"RemoveRanges"}',$9::jsonb)`,
        [
          ...[command, project, timeline.id, editor, newId(), "a".repeat(64)],
          ...[before.stateSha256, after.stateSha256],
          JSON.stringify(restoreCommand(after.timeline, before.timeline)),
        ],
      );
      await applyMigrations(pool);
      await new PostgresSilenceEdits(pool).undo(
        editor,
        project,
        timeline.id,
        command,
        after.stateSha256,
      );
      const versions = new PostgresTimelineVersions(pool),
        restore = (actor: UserId) =>
          versions.move(actor, project, timeline.id, before.stateSha256, {
            kind: "restore",
            version: 1,
          });
      await assert.rejects(restore(owner), { code: "not_redoable" });
      assert.equal((await restore(editor)).stored.stateSha256, after.stateSha256);
      assert.deepEqual(
        (await pool.query("SELECT status,undone_at FROM editing_silence_commands")).rows,
        [{ status: "committed", undone_at: null }],
      );
    } finally {
      await rm(older, { recursive: true, force: true });
    }
  }),
);

/**
 * 30 minutes with 120 clips and 4,500 caption blocks: about 0.9 MB of JSON, near the limit of 1 MiB.
 * `edit` makes the state distinct.
 */
function longTimeline(base: TimelineSnapshot, edit: number): TimelineSnapshot {
  const durationUs = String(1_800_000_000),
    assets = [40, 41, 42].map(fixtureId),
    track = base.tracks[0]!;
  // Text that compresses like speech, not like one repeated word.
  const text = (n: number) => ((n * 2_654_435_761) % 4_294_967_296).toString(36);
  return {
    ...base,
    composition: { ...base.composition, width: 1280, height: 720, durationUs },
    sources: assets.map((id) => ({ id, kind: "video", durationUs })),
    tracks: [
      {
        ...track,
        clips: Array.from({ length: 120 }, (_, i) => ({
          ...track.clips[0]!,
          id: fixtureId(1_000 + i),
          sourceId: assets[i % 3]!,
          inPoint: String(i * 15_000_000),
          outPoint: String((i + 1) * 15_000_000),
          timelineStartUs: String(i * 15_000_000),
          volumeDb: i === 0 ? edit / 1_000 - 20 : 0,
        })),
      },
    ],
    captionsV1: assets.map((assetId, t) => ({
      schemaVersion: "1.0.0",
      id: fixtureId(50 + t),
      createdBy: fixtureId(60),
      assetId,
      sourceSha256: SOURCE_SHA,
      sourceDurationUs: durationUs,
      evidence: { kind: "media-analysis", documentSha256: SOURCE_SHA, version: "1.0.0" },
      style: DEFAULT_CAPTION_STYLE,
      rules: {
        maxCharacters: 32,
        maxLines: 2,
        maxCharactersPerSecond: 20,
        minDurationUs: "1000000",
      },
      blocks: Array.from({ length: 1_500 }, (_, b) => {
        const at = b * 1_200_000,
          word = (n: number) => ({
            text: text(t * 10_000 + b * 2 + n),
            startUs: String(at + n * 600_000),
            endUs: String(at + n * 600_000 + 550_000 + ((b * 7_919) % 40_000)),
            confidence: 0.9,
          });
        return { startUs: String(at), endUs: String(at + 1_200_000), lines: [[word(0), word(1)]] };
      }),
    })),
  };
}
/** Saves a state as the timeline store does, without the membership check. */
async function save(pool: Pool, snapshot: TimelineSnapshot, insert = false): Promise<string> {
  const sha = contentHash(snapshot);
  await pool.query(
    insert
      ? "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)"
      : "UPDATE editing_timelines SET snapshot=$3::jsonb,state_sha256=$4 WHERE id=$1 AND project_id=$2",
    [snapshot.id, snapshot.projectId, JSON.stringify(snapshot), sha],
  );
  return sha;
}
/** What the version history of all timelines takes in this database. */
const storage = async (pool: Pool) =>
  (
    await pool.query<{ states: number; bytes: number; versions: number }>(
      `SELECT count(*)::integer AS states,coalesce(sum(pg_column_size(snapshot)),0)::integer AS bytes,
         (SELECT count(*)::integer FROM editing_timeline_versions) AS versions
       FROM editing_timeline_snapshots`,
    )
  ).rows[0]!;

test(
  "undo, redo and restore store no state again, and are limited (QA-208-2)",
  { timeout: 120_000 },
  () =>
    withDatabase("moves", async (pool) => {
      const w = await world(pool);
      try {
        const { owner, editor, viewer, project, source, post, answer } = w;
        const created = await answer<EditorView>(
            await post(`/${project}/timelines`, { mediaAssetId: source }, owner),
            201,
          ),
          route = `/${project}/timelines/${created.timeline.id}`,
          split = await answer<EditorView>(
            await post(
              `${route}/split`,
              {
                stateSha256: created.stateSha256,
                clipId: created.timeline.tracks[0]!.clips[0]!.id,
                atUs: "1000000",
              },
              owner,
            ),
            201,
          );
        const before = await storage(pool);
        assert.deepEqual([before.states, before.versions], [2, 2]);
        // The report: 200 alternating undos and redos. Then the same with restore.
        let { stateSha256 } = split;
        for (let i = 0; i < 220; i++) {
          const kind =
            i < 200 ? (["undo", "redo"] as const)[i % 2]! : `versions/${1 + (i % 2)}/restore`;
          stateSha256 = (
            await answer<Moved>(await post(`${route}/${kind}`, { stateSha256 }, owner))
          ).stateSha256;
        }
        assert.deepEqual(await storage(pool), { ...before, versions: 222 });

        // From here no time passes. Of the requests above, 29 are still in the window.
        w.pace.stepMs = 0;
        const statuses = async (actor: UserId, count: number) => {
          const seen: Record<number, number> = {};
          for (let i = 0; i < count; i++) {
            const { status } = await post(`${route}/undo`, { stateSha256: "0".repeat(64) }, actor);
            seen[status] = (seen[status] ?? 0) + 1;
          }
          return seen;
        };
        assert.deepEqual(await statuses(viewer, 5), { 403: 5 });
        // A request that ends in a conflict counts too.
        assert.deepEqual(await statuses(owner, 35), { 409: 30, 429: 5 });
        for (const kind of ["undo", "redo", "versions/1/restore"]) {
          const refused = await post(`${route}/${kind}`, { stateSha256 }, owner);
          assert.equal(refused.status, 429);
          assert.equal(refused.headers.get("retry-after"), "2");
          assert.equal(((await refused.json()) as { statusCode: number }).statusCode, 429);
        }
        assert.deepEqual(await statuses(editor, 65), { 409: 60, 429: 5 });
        assert.equal((await storage(pool)).versions, 222);
        w.pace.at += 60_000;
        await answer(await post(`${route}/undo`, { stateSha256 }, owner));
      } finally {
        await w.close();
      }
    }),
);

test(
  "1,000 edits of a 30-minute timeline keep a bounded number of states (QA-208-2)",
  { timeout: 300_000 },
  (t) =>
    withDatabase("retention", async (pool) => {
      const w = await world(pool);
      try {
        const { owner, viewer, project, get, post, answer } = w,
          base = { ...silenceTimeline().timeline.toSnapshot(), projectId: project },
          first = longTimeline(base, 0),
          json = Buffer.byteLength(JSON.stringify(first)),
          route = `/${project}/timelines/${base.id}`;
        // The domain accepts it as it is.
        assert.equal(contentHash(Timeline.restore(first).toSnapshot()), contentHash(first));
        assert.ok(json > 800_000 && json < 1_048_576, `${json} bytes`);
        await save(pool, first, true);
        const one = await storage(pool);
        let last = "",
          most = one;
        const states = [contentHash(first)],
          [head, tail] = canonicalJson(first).split('"volumeDb":-20}') as [string, string];
        for (let edit = 1; edit <= 1_000; edit++) {
          // The canonical text of longTimeline(base, edit), without building it 1,000 times.
          const text = `${head}"volumeDb":${edit / 1_000 - 20}}${tail}`;
          last = createHash("sha256").update(text).digest("hex");
          await pool.query(
            "UPDATE editing_timelines SET snapshot=$2::jsonb,state_sha256=$3 WHERE id=$1",
            [base.id, text, last],
          );
          states.push(last);
          if (edit % 50) continue;
          const now = await storage(pool);
          assert.equal(now.versions, edit + 1);
          if (now.bytes > most.bytes) most = now;
        }
        const end = await storage(pool),
          size = async () =>
            (
              await pool.query<{ states: string; versions: string }>(
                `SELECT pg_size_pretty(pg_total_relation_size('editing_timeline_snapshots')) AS states,
                   pg_size_pretty(pg_total_relation_size('editing_timeline_versions')) AS versions`,
              )
            ).rows[0]!;
        t.diagnostic(
          `${json} bytes of JSON, ${one.bytes} stored; most ${JSON.stringify(most)}; end ${JSON.stringify(end)}; on disk ${JSON.stringify(await size())}`,
        );
        const budget = 32 * 1024 * 1024;
        assert.ok(most.bytes <= budget && end.bytes <= budget);
        // The budget is used, not cut much too early.
        assert.ok(end.bytes > budget - 2 * one.bytes);
        assert.equal(end.versions, 1_001);
        assert.equal(last, contentHash(longTimeline(base, 1_000)));

        // The whole history is still listed. It says which versions are gone.
        const oldest = 1_001 - end.states + 1,
          page = await answer<History>(await get(`${route}/versions?before=${oldest + 2}`, viewer));
        assert.deepEqual(
          page.versions.slice(0, 4).map((v) => [v.version, v.available]),
          [
            [oldest + 1, true],
            [oldest, true],
            [oldest - 1, false],
            [oldest - 2, false],
          ],
        );
        const expired = async (response: Response) =>
          assert.deepEqual(
            [response.status, ((await response.json()) as { code: string }).code],
            [410, "version_expired"],
          );
        await expired(await get(`${route}/versions/1`, viewer));
        await expired(await get(`${route}/versions/${oldest}/diff`, viewer));
        await expired(await get(`${route}/versions/1001/diff?from=1`, viewer));
        await expired(await post(`${route}/versions/1/restore`, { stateSha256: last }, owner));
        assert.equal((await w.store.load(project, base.id)).stateSha256, last);
        assert.deepEqual(await storage(pool), end);

        // Every kept version is exact, down to the oldest one, and restoring it stores nothing.
        const kept = await answer<Version>(await get(`${route}/versions/${oldest}`, viewer));
        assert.equal(contentHash(kept.timeline), states[oldest - 1]);
        const restored = await answer<Moved>(
          await post(`${route}/versions/${oldest}/restore`, { stateSha256: last }, owner),
        );
        assert.equal(restored.stateSha256, states[oldest - 1]);
        assert.deepEqual(await storage(pool), { ...end, versions: 1_002 });
        // The state that was restored is a recent one now, so the next edit drops another.
        await save(pool, longTimeline(base, 1_001));
        const seen = await answer<History>(
          await get(`${route}/versions?before=${oldest + 2}`, viewer),
        );
        assert.deepEqual(
          seen.versions.slice(0, 2).map((v) => [v.version, v.available]),
          [
            [oldest + 1, false],
            [oldest, true],
          ],
        );
        // An expired state that comes back is kept again, for every version that has it.
        assert.equal(await save(pool, first), states[0]);
        assert.equal(
          contentHash((await answer<Version>(await get(`${route}/versions/1`, viewer))).timeline),
          states[0],
        );
      } finally {
        await w.close();
      }
    }),
);

test("a small timeline keeps 500 states, and undo stops where they end", { timeout: 60_000 }, () =>
  withDatabase("count", async (pool) => {
    await applyMigrations(pool);
    const { timeline } = silenceTimeline(),
      project = projectId(timeline.projectId),
      owner = userId(newId()),
      versions = new PostgresTimelineVersions(pool);
    await addProject(pool, project);
    await addUser(pool, owner);
    await pool.query(
      "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,'owner',1)",
      [project, owner],
    );
    const state = (edit: number) =>
      silenceTimeline((s) => {
        s.tracks[0]!.clips[0]!.volumeDb = -edit / 1_000;
      }).timeline.toSnapshot();
    let sha = await save(pool, state(0), true);
    for (let edit = 1; edit <= 502; edit++) sha = await save(pool, state(edit));
    assert.equal((await storage(pool)).states, 500);
    const history = async () => (await versions.history(project, timeline.id, null, 1))!;
    const move = async (kind: "undo" | "redo") =>
      ({ stateSha256: sha } = (
        await versions.move(owner, project, timeline.id, sha, { kind })
      ).stored);
    // 503 versions: 4 is the oldest with a state.
    for (let step = 1; step < 500; step++) await move("undo");
    assert.equal((await history()).undo, null);
    assert.equal((await versions.read(project, timeline.id, 4))!.version.stateSha256, sha);
    const { currentVersion } = await history();
    assert.equal(currentVersion, 503 + 499);
    await assert.rejects(move("undo"), TimelineStateExpired);
    assert.equal((await history()).currentVersion, currentVersion);
    // The way back is open.
    await move("redo");
    assert.equal(sha, contentHash(state(4)));
    assert.equal((await storage(pool)).states, 500);
  }),
);

test(
  "the versions of migration 0034 keep their states, each stored once",
  { timeout: 60_000 },
  () =>
    withDatabase("snapshots", async (pool) => {
      const migrations = path.resolve(__dirname, "../migrations"),
        older = await mkdtemp(path.join(tmpdir(), "editagent-migrations-"));
      try {
        for (const file of await readdir(migrations))
          if (file < "0038") await copyFile(path.join(migrations, file), path.join(older, file));
        await applyMigrations(pool, older);
        const base = silenceTimeline().timeline.toSnapshot();
        await addProject(pool, base.projectId);
        // The states 0, 1, 2, 1, 0, 1, …
        const edits = Array.from({ length: 12 }, (_, i) => [0, 1, 2, 1][i % 4]!);
        for (const [i, edit] of edits.entries())
          await save(pool, longTimeline(base, edit), i === 0);
        const rows = async (from: string) =>
          (
            await pool.query(
              `SELECT version,kind,author_kind,actor_id,agent_run_id,commands,summary,state_sha256,
               undo_version,redo_version,source_version,personal_edits,created_at::text,
               md5(snapshot::text) FROM ${from} ORDER BY version`,
            )
          ).rows;
        const size = async () =>
          Number(
            (
              await pool.query(
                "SELECT pg_total_relation_size('editing_timeline_versions') AS bytes",
              )
            ).rows[0].bytes,
          );
        const before = await rows("editing_timeline_versions"),
          bytes = await size();
        assert.equal(before.length, 12);
        assert.ok((await applyMigrations(pool)).includes("0038_timeline_snapshots.sql"));
        assert.deepEqual(await rows(STATES), before);
        assert.equal((await storage(pool)).states, 3);
        // The old copies are gone from the disk too.
        assert.ok(bytes > 2_000_000 && (await size()) < 100_000, `${bytes} to ${await size()}`);
        const versions = new PostgresTimelineVersions(pool),
          project = projectId(base.projectId);
        for (const [i, edit] of edits.slice(0, 3).entries())
          assert.deepEqual(
            contentHash((await versions.read(project, base.id, i + 1))!.timeline.toSnapshot()),
            contentHash(longTimeline(base, edit)),
          );
        await assert.rejects(pool.query("DELETE FROM editing_timeline_versions"), {
          code: "23514",
        });
      } finally {
        await rm(older, { recursive: true, force: true });
      }
    }),
);
