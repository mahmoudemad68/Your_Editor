/**
 * The configured Claude planner from the request of a creator to the finished run, against real
 * PostgreSQL and Redis. The HTTP API, admission, the queue, the agent worker, its tools, its render
 * port and the Anthropic adapter are the real ones. The provider is a server on the loopback
 * interface with constructed replies, and a renderer that only writes its proof ends the renders.
 * No provider is called, and the key is random text of this process.
 *
 * The database belongs to this file. DATABASE_URL and REDIS_URL name the servers.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { Writable } from "node:stream";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { captureTelemetry } from "../../packages/shared/dist/telemetry-testing.js";

const { AbortController, URL, performance } = globalThis;
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "apps/api/package.json"));
const worker = createRequire(path.join(root, "workers/agent-worker/package.json"));
const queueRequire = createRequire(path.join(root, "packages/job-queue/package.json"));
const { Pool } = require("pg");
const {
  PostgresAgentRuns,
  configuredPlanner,
  consumeAgentRuns,
  createControlledReplayPermit,
  offlinePlanner,
  plannerModel,
  plannerPricing,
  usagePrice,
} = require("@editagent/agent-core");
const {
  Timeline,
  createUuidV7,
  editorPresentation,
  instant,
  mediaAssetId,
  renderDimensions,
  userId,
} = require("@editagent/domain");
const {
  BullMqJobQueue,
  PostgresJobRepository,
  enqueueJob,
  timelineRenderJob,
} = require("@editagent/job-queue");
const { AgentAuditPageSchema, AgentExportSchema, AgentRunSchema } = require("@editagent/schemas");
const { createServiceLogger, parsePlannerSettings } = require("@editagent/shared");
const { contentHash } = require("@editagent/tool-sdk");
const {
  InMemoryMediaAssetRepository,
} = require("./dist/application/in-memory-media-repository.js");
const { MemoryObjectStorage } = require("./dist/application/memory-object-storage.js");
const { createApiApplication } = require("./dist/create-api-application.js");
const { issueSessionAccess } = require("./dist/fixtures/access-session.js");
const {
  highlightAnalysis,
  highlightModel,
  highlightTranscript,
} = require("./dist/fixtures/highlight-run.test.js");
const { migrateDatabase } = require("./dist/infrastructure/database-pool.js");
const { JwtSessionTokens } = require("./dist/infrastructure/jwt-session-tokens.js");
const {
  PostgresRefreshSessionRepository,
} = require("./dist/infrastructure/postgres-identity-repository.js");
const {
  PostgresProjectRepository,
} = require("./dist/infrastructure/postgres-project-repository.js");
const { consumeControlledWorker } = worker("./dist/controlled.js");
const { LedgerRenderPort } = worker("./dist/render-port.js");
const { QueueTimelineRenderPort } = worker("./dist/render-queue-port.js");

const newId = () => createUuidV7(Date.now(), randomBytes(10));
const now = () => instant(BigInt(Date.now()));
const KEY = randomBytes(32).toString("hex");
const RENDER_VERSION = "d".repeat(64);
const SOURCE_SHA256 = "a".repeat(64);
const OWNER = userId(newId());
const EMAIL = `${OWNER}@example.test`;
const settings = parsePlannerSettings("test", { EDITAGENT_PLANNER_PROVIDER: "anthropic" });
const permit = createControlledReplayPermit({
  nodeEnvironment: "test",
  runtime: "development",
  qualification: "isolated-v1",
});
const planner = offlinePlanner(settings, permit);
const tokens = new JwtSessionTokens("claude-planner-test-secret-of-32-characters");
/** Everything that the processes of this test wrote to a log. */
const logs = [];
const sink = () =>
  new Writable({
    write(chunk, _encoding, done) {
      logs.push(chunk.toString());
      done();
    },
  });

let admin, config, pool, queue, redisUrl, telemetry, sessions, directory;
/** What the provider got, and what it answers: `script` maps a request to a value or a response. */
let received = [];
let script = () => assert.fail("no script");
let endpoint;
const provider = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const authorized = request.headers["x-api-key"] === KEY && request.url === "/v1/messages";
    received.push({ authorized, body });
    void Promise.resolve(script(body)).then(({ status = 200, value, headers = {}, usage }) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(
        JSON.stringify(
          status === 200
            ? {
                id: `msg_${received.length}`,
                type: "message",
                role: "assistant",
                model: body.model,
                stop_reason: "end_turn",
                stop_sequence: null,
                content: [{ type: "text", text: JSON.stringify(value) }],
                usage: usage ?? { input_tokens: 3000, output_tokens: 400 },
              }
            : { type: "error", error: { type: "error", message: `refused ${KEY}` } },
        ),
      );
    });
  });
});

before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL must name a PostgreSQL server");
  assert.ok(process.env.REDIS_URL, "REDIS_URL must name a Redis server");
  const url = new URL(process.env.DATABASE_URL);
  admin = new Pool({ connectionString: url.href, max: 2 });
  const name = `editagent_claude_planner_${process.pid}`;
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  config = {
    databaseUrl: url.href,
    databaseConnectTimeoutMs: 2_000,
    databaseStatementTimeoutMs: 8_000,
  };
  await migrateDatabase(config);
  pool = workerPool();
  const redis = new URL(process.env.REDIS_URL);
  redis.pathname = "/11";
  redisUrl = redis.href;
  await withRedis((client) => client.flushdb());
  queue = new BullMqJobQueue(redisUrl);
  sessions = new PostgresRefreshSessionRepository(pool);
  await pool.query(
    "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$fixture',1,1)",
    [OWNER, EMAIL],
  );
  telemetry = captureTelemetry("test");
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
  directory = await mkdtemp(path.join(tmpdir(), "claude-planner-"));
});
after(async () => {
  provider.closeAllConnections();
  provider.close();
  await telemetry?.stop();
  await queue?.close(true);
  if (redisUrl) await withRedis((client) => client.flushdb());
  await pool?.end();
  if (config !== undefined)
    await admin.query(
      `DROP DATABASE ${new URL(config.databaseUrl).pathname.slice(1)} WITH (FORCE)`,
    );
  await admin?.end();
  if (directory) await rm(directory, { recursive: true, force: true });
});

/** The connections that the agent worker opens. */
const workerPool = () =>
  new Pool({
    connectionString: config.databaseUrl,
    max: 11,
    connectionTimeoutMillis: 1000,
    query_timeout: 5000,
  });
async function withRedis(work) {
  const { Redis } = queueRequire("ioredis");
  const client = new Redis(redisUrl);
  try {
    return await work(client);
  } finally {
    client.disconnect();
  }
}

/** A project of OWNER with the constructed interview, analysed and on a timeline. Only a `heard` one has
 * the regions of the speech detector, which music needs. */
async function project(heard = false) {
  const [id, timelineId, track, clip, source] = [1, 2, 3, 4, 5].map(newId);
  const { durationUs } = highlightTranscript(true);
  await pool.query("INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,$2,1,1)", [
    id,
    "Private project name",
  ]);
  await pool.query(
    "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,'owner',1)",
    [id, OWNER],
  );
  await pool.query(
    `INSERT INTO media_assets(id,project_id,kind,storage_key,upload_state,display_filename,mime_type,
       byte_size,content_sha256,created_at,updated_at,duration,inspection_status,frame_rate_mode,
       validation_status,validation_policy_signature,validation_source_sha256,validation_checked_at)
     VALUES($1,$2,'video',$3,'uploaded','private-file-name.mp4','video/mp4',100,$4,1,1,$5,'completed',
       'constant','validated',$4,$4,1)`,
    [source, id, `projects/${id}/media/sha256/${SOURCE_SHA256}`, SOURCE_SHA256, durationUs],
  );
  await pool.query(
    "INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)",
    [
      source,
      id,
      SOURCE_SHA256,
      JSON.stringify(highlightAnalysis(source, SOURCE_SHA256, true, heard)),
    ],
  );
  const snapshot = Timeline.restore({
    id: timelineId,
    projectId: id,
    createdAt: "1",
    composition: {
      width: 1920,
      height: 1080,
      frameRate: { numerator: "25", denominator: "1" },
      durationUs,
    },
    sources: [{ id: source, kind: "video", durationUs }],
    tracks: [
      {
        id: track,
        timelineId,
        kind: "video",
        transitions: [],
        clips: [
          {
            id: clip,
            trackId: track,
            kind: "video",
            inPoint: "0",
            outPoint: durationUs,
            timelineStartUs: "0",
            sourceId: source,
            text: null,
            componentId: null,
            opacity: 1,
            volumeDb: 0,
            effects: [],
          },
        ],
      },
    ],
  }).toSnapshot();
  const sha256 = contentHash(snapshot);
  await pool.query(
    "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)",
    [timelineId, id, JSON.stringify(snapshot), sha256],
  );
  return { id, timelineId, sha256, snapshot };
}

/** The API with these runs, as main.ts composes them. */
async function serve(t, agentRuns) {
  const app = await createApiApplication({
    agentRuns,
    projects: new PostgresProjectRepository(pool),
    media: new InMemoryMediaAssetRepository(),
    objects: new MemoryObjectStorage(),
    clock: { now },
    ids: { next: newId },
    mediaIds: { next: () => mediaAssetId(newId()) },
    presignTtlSeconds: 60,
    logger: createServiceLogger("api", sink()),
    auth: {
      tokens,
      sessions,
      now: () => BigInt(Date.now()),
      cookieSecure: false,
      trustedOrigins: [],
      trustedProxies: [],
    },
  });
  await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const { token } = await issueSessionAccess(tokens, sessions, OWNER, now());
  const origin = `http://127.0.0.1:${app.getHttpServer().address().port}/projects`;
  return async (route, body) => {
    const response = await fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        cookie: `editagent_access=${token}; editagent_csrf=csrf`,
        "x-editagent-csrf": "csrf",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
}

const target = { targetPlatform: "reels", targetDurationUs: "30000000" };
const asking = (p, more) => ({
  idempotencyKey: newId(),
  timelineId: p.timelineId,
  stateSha256: p.sha256,
  ...more,
});

/** Answers from the constructed interview, as the replay of the other tests does. */
function answers(p, reading) {
  const { model } = highlightModel(p.snapshot, reading);
  return async (body) => ({
    value: (
      await model.structured(
        {
          messages: [{ role: "user", content: body.messages.at(-1).content[0].text }],
          maxOutputTokens: body.max_tokens,
          deadlineAtMs: Date.now() + 10_000,
          format: { name: "reply", schema: { type: "object" } },
        },
        new AbortController().signal,
      )
    ).structured,
  });
}

/** Ends every requested render with the proof that the render worker writes. */
function renderer(signal) {
  const render = async () => {
    const waiting = await pool.query(
      "SELECT id,subject_id,payload FROM jobs WHERE job_type='render.remotion' AND status='Queued'",
    );
    for (const job of waiting.rows) {
      const { timeline } = job.payload.props;
      const frames = Math.ceil(Number(timeline.composition.durationUs) / 40_000);
      const proof = {
        schemaVersion: "1.0.0",
        jobId: job.id,
        artifactSha256: "a".repeat(64),
        inputSha256: "b".repeat(64),
        timelineSha256: contentHash(timeline),
        renderVersion: job.payload.renderVersion,
        durationUs: String(frames * 40_000),
        videoFrames: frames,
        audioPresent: true,
        videoCodec: "h264",
        audioCodec: "aac",
        ...renderDimensions(timeline.composition, job.payload.profile),
        frameRate: timeline.composition.frameRate,
        validation: "render_worker_ffprobe_v1",
      };
      await pool.query(
        "INSERT INTO render_output_validations(job_id,project_id,proof) VALUES($1,$2,$3::jsonb)",
        [job.id, job.subject_id, JSON.stringify(proof)],
      );
      await pool.query("UPDATE jobs SET status='Completed' WHERE id=$1", [job.id]);
    }
  };
  return (async () => {
    while (!signal.aborted) {
      await render();
      await delay(50);
    }
  })();
}

const stateOf = async (id) =>
  (
    await pool.query(
      "SELECT r.state,r.stop_reason,j.status FROM agent_runs r JOIN jobs j ON j.id=r.id WHERE r.id=$1",
      [id],
    )
  ).rows[0];
async function ended(id, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const row = await stateOf(id);
    if (row && ["Completed", "Failed", "Cancelled"].includes(row.state)) return row;
    assert.ok(Date.now() < end, `run ${id} did not end: ${JSON.stringify(row)}`);
    await delay(50);
  }
}
/** The agent worker with the planner, as its index.ts composes it and ends it. With a connection of its
 * own a stop leaves the run and its message as the loss of the process does. */
function runWorker(render = new QueueTimelineRenderPort(pool, queue, RENDER_VERSION), own) {
  const stop = new AbortController();
  let errors = 0;
  const running = consumeControlledWorker(
    {
      pool,
      queue: own ?? queue,
      permit: planner.permit,
      modelForRun: async () =>
        plannerModel(planner, () => KEY, {
          endpoint,
          allowedOrigins: [new URL(endpoint).origin],
          allowedAddresses: ["127.0.0.1"],
        }),
      render,
      logger: createServiceLogger("agent-worker", sink()),
    },
    stop.signal,
    () => (errors += 1),
  );
  return {
    async stop() {
      stop.abort();
      await own?.close(true);
      await running;
      return errors;
    },
  };
}
/** That worker and a renderer until `work` is done. */
async function withWorker(work) {
  const stop = new AbortController(),
    worker = runWorker(),
    rendering = renderer(stop.signal);
  let errors;
  try {
    await work();
  } finally {
    stop.abort();
    errors = await worker.stop();
    await rendering;
  }
  return errors;
}

test("a run with a target and a revision are planned, edited and rendered by the configured planner", async (t) => {
  const api = await serve(t, new PostgresAgentRuns(pool, planner.permit, planner));
  const p = await project();
  received = [];

  script = answers(p, { platform: "reels", durationSeconds: 30, captions: true, framing: "fill" });
  const admitted = await api(`/${p.id}/agent-runs`, asking(p, target));
  assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  assert.deepEqual(admitted.body.runtime, { driver: "controlled-loop-v1", planner: "configured" });
  const q = await project();
  let revision;
  const errors = await withWorker(async () => {
    assert.deepEqual(
      { ...(await ended(admitted.body.id)), status: null },
      { state: "Completed", stop_reason: null, status: null },
    );
    script = answers(q, {
      intent: "remove",
      reference: { kind: "topic", phrase: "coffee machine", which: "only" },
    });
    revision = await api(
      `/${q.id}/agent-runs`,
      asking(q, {
        revision: { request: "Remove the part about the coffee machine", creativity: "balanced" },
      }),
    );
    assert.equal(revision.status, 201, JSON.stringify(revision.body));
    assert.equal((await ended(revision.body.id)).state, "Completed");
  });
  assert.equal(errors, 0);
  // Every call had the key, the model and no thinking, and nothing that names the creator or a file.
  assert.ok(received.length >= 3);
  for (const { authorized, body } of received) {
    assert.equal(authorized, true);
    assert.equal(body.model, "claude-sonnet-5-5");
    assert.deepEqual(body.thinking, { type: "between_tools" });
    for (const personal of [OWNER, EMAIL, "Private project name", "private-file-name", KEY])
      assert.equal(JSON.stringify(body).includes(personal), false, personal);
  }

  for (const [owner, run] of [
    [p, admitted.body.id],
    [q, revision.body.id],
  ]) {
    const view = AgentRunSchema.parse((await api(`/${owner.id}/agent-runs/${run}`)).body);
    assert.deepEqual([view.state, view.runtime.planner], ["Completed", "configured"]);
    const exported = await api(`/${owner.id}/agent-runs/${run}/export`);
    AgentExportSchema.parse(exported.body);
    // Every call has its receipt: the usage as the provider said it, within what the call reserved.
    const calls = (
      await pool.query("SELECT audit FROM agent_model_calls WHERE run_id=$1 ORDER BY ordinal", [
        run,
      ])
    ).rows.map((row) => row.audit);
    // The reading and the scores of the short-form run, and the reading of the revision.
    assert.equal(calls.length > 1, run === admitted.body.id);
    let reserved = 0;
    for (const { outcome, receipt, reservation } of calls) {
      assert.equal(outcome, "succeeded");
      assert.equal(receipt.pricingVersion, plannerPricing["claude-sonnet-5-5"].version);
      assert.deepEqual([receipt.usage.inputTokens, receipt.usage.outputTokens], [3000, 400]);
      // 3000 x 2 + 400 x 10 micro-dollars.
      assert.equal(usagePrice(planner.capabilities, receipt.usage), 10_000);
      assert.ok(reservation.costMicros >= 10_000);
      reserved += reservation.costMicros;
    }
    assert.ok(reserved <= settings.maxCostMicrosPerRun);

    // The render is the one that the API requests for the same timeline.
    const [render] = (
      await pool.query(
        "SELECT queue_name,idempotency_key,payload,status FROM jobs WHERE job_type='render.remotion' AND subject_id=$1",
        [owner.id],
      )
    ).rows;
    const stored = (
      await pool.query("SELECT snapshot,state_sha256 FROM editing_timelines WHERE id=$1", [
        owner.timelineId,
      ])
    ).rows[0];
    assert.notEqual(stored.state_sha256, owner.sha256);
    assert.equal(render.queue_name, "render-remotion-v1");
    assert.match(
      render.idempotency_key,
      new RegExp(`^render:${owner.id}:${OWNER}:req_[a-f0-9]{32}$`),
    );
    const { correlationId: _correlation, ...payload } = render.payload;
    assert.deepEqual(payload, {
      schemaVersion: 1,
      compositionId: "TimelineV1",
      profile: "final",
      renderVersion: RENDER_VERSION,
      props: JSON.parse(JSON.stringify({ timeline: stored.snapshot, ...editorPresentation() })),
    });
  }
});

test("the mood of the creator gives a run of the configured planner its music, and no request has it", async (t) => {
  const track = newId(),
    sha256 = contentHash(track);
  await pool.query(
    `INSERT INTO assets(id,category,name,tags,bpm,moods,license_kind,license_id,license_url,attribution,
       source_name,source_url,trust_level,content_sha256,storage_key,mime_type,byte_size,duration_us,
       loop_start_us,loop_end_us,audio_codec,sample_rate,audio_channels,validator,created_at)
     VALUES($1,'music','Paper Kite','{}',100,'{dreamy}','spdx','CC-BY-4.0',
       'https://creativecommons.org/licenses/by/4.0/','Paper Kite by Ada Example, CC BY 4.0',
       'Example Library','https://example.com/paper-kite','curated',$2,'assets/sha256/'||$2||'.m4a',
       'audio/mp4',1000,24000000,0,19200000,'aac',48000,2,'test',0)`,
    [track, sha256],
  );
  const api = await serve(t, new PostgresAgentRuns(pool, planner.permit, planner));
  const p = await project(true);
  received = [];
  script = answers(p, { platform: "reels", durationSeconds: 30, captions: true, framing: "fill" });
  const admitted = await api(
    `/${p.id}/agent-runs`,
    asking(p, { ...target, targetMusicMood: "dreamy" }),
  );
  assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  const { id } = admitted.body;
  assert.equal(
    await withWorker(async () => {
      const { state, stop_reason: reason } = await ended(id);
      assert.deepEqual([state, reason], ["Completed", null]);
    }),
    0,
  );
  const [{ configuration }] = (
    await pool.query("SELECT configuration FROM agent_loop_sessions WHERE run_id=$1", [id])
  ).rows;
  assert.equal(configuration.planner, "configured");
  assert.deepEqual(configuration.requiredCapabilities, [
    "highlights",
    "remove_ranges",
    "reframe",
    "timed_captions",
    "render",
    "music",
  ]);
  const steps = (
    await pool.query("SELECT tool_name,outcome FROM agent_steps WHERE run_id=$1 ORDER BY ordinal", [
      id,
    ])
  ).rows;
  assert.deepEqual(steps.at(-1), { tool_name: "editing.select-music", outcome: "succeeded" });
  const [{ snapshot }] = (
    await pool.query("SELECT snapshot FROM editing_timelines WHERE id=$1", [p.timelineId])
  ).rows;
  const bed = snapshot.tracks.find(({ id }) => id === snapshot.audioMixV1.music.trackId);
  assert.ok(bed.clips.every(({ sourceId }) => sourceId === track));
  assert.deepEqual(
    (
      await pool.query("SELECT asset_id FROM project_asset_credits WHERE project_id=$1", [p.id])
    ).rows.map((row) => row.asset_id),
    [track],
  );
  assert.ok(received.length >= 2);
  for (const { body } of received)
    assert.doesNotMatch(JSON.stringify(body), /dreamy|Paper Kite|select-music/i);
});

/** The render jobs of a project in the ledger, and the ids of those that are on the queue. */
async function rendersOf(p) {
  const { rows } = await pool.query(
    `SELECT j.id,j.status,s.render_job_id=j.id AS bound FROM jobs j
     LEFT JOIN agent_runs r ON r.project_id=j.subject_id LEFT JOIN agent_loop_sessions s ON s.run_id=r.id
     WHERE j.job_type='render.remotion' AND j.subject_id=$1`,
    [p.id],
  );
  const published = await withRedis(async (client) => {
    const ids = [];
    for (const key of await client.keys("bull:render-remotion-v1:*"))
      if ((await client.type(key)) === "hash")
        if ((await client.hget(key, "data"))?.includes(p.id)) ids.push(key.split(":").at(-1));
    return ids;
  });
  return { rows, published };
}
async function eventually(check, message) {
  const end = Date.now() + 30_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, message);
    await delay(50);
  }
}
const signalled = () => {
  let done;
  const promise = new Promise((resolve) => (done = resolve));
  return { promise, done };
};
/** The production port, held once while the admission transaction is open: between its check of the run
 * and its write, or after its write. */
class HeldRenderPort extends QueueTimelineRenderPort {
  entered = signalled();
  gate = signalled();
  late = signalled();
  held = false;
  constructor(when) {
    super(pool, queue, RENDER_VERSION);
    this.when = when;
  }
  async hold(when) {
    if (this.when !== when || this.held) return;
    this.held = true;
    this.entered.done();
    await this.gate.promise;
  }
  async admitted(...input) {
    await super.admitted(...input);
    await this.hold("before its write");
  }
  async start(...input) {
    try {
      const result = await super.start(...input);
      await this.hold("after its write");
      this.late.done("written");
      return result;
    } catch (error) {
      this.late.done(error.code);
      throw error;
    }
  }
}
/** A short-form run of a new project, admitted by the API. */
async function admitted(t) {
  const api = await serve(t, new PostgresAgentRuns(pool, planner.permit, planner));
  const p = await project();
  script = answers(p, { platform: "reels", durationSeconds: 30, captions: true, framing: "fill" });
  const run = await api(`/${p.id}/agent-runs`, asking(p, target));
  assert.equal(run.status, 201, JSON.stringify(run.body));
  return { p, id: run.body.id, cancel: () => api(`/${p.id}/agent-runs/${run.body.id}/cancel`, {}) };
}

for (const [when, outcome] of [
  ["before its write", "fenced"],
  ["after its write", "written"],
])
  test(`an abort that wins while the render is admitted leaves no render, with the writer held ${when}`, async (t) => {
    const { p, id, cancel } = await admitted(t);
    const held = new HeldRenderPort(when),
      worker = runWorker(held);
    await held.entered.promise;
    // The abort ends the transaction. Only then does the writer go on.
    await worker.stop();
    assert.equal((await stateOf(id)).state, "Rendering");
    held.gate.done();
    assert.equal(await held.late.promise, outcome);
    assert.deepEqual(await rendersOf(p), { rows: [], published: [] });

    assert.equal((await cancel()).status, 201);
    const next = runWorker();
    await delay(2500);
    assert.equal(await next.stop(), 0);
    assert.deepEqual(await rendersOf(p), { rows: [], published: [] });
  });

test("a live worker that loses its lease while the render is admitted stores no render later", async (t) => {
  const { p, id } = await admitted(t);
  const held = new HeldRenderPort("before its write"),
    worker = runWorker(held);
  try {
    await held.entered.promise;
    // The heartbeat waits for the run row until its query times out, and that aborts the admission. The
    // same worker takes the run again, finds that no render was accepted and does not ask twice.
    assert.equal((await ended(id)).state, "Failed");
    const { rows } = await pool.query("SELECT planning_stop_reason FROM agent_runs WHERE id=$1", [
      id,
    ]);
    assert.equal(rows[0].planning_stop_reason, "RENDER_UNCONFIRMED");
    held.gate.done();
    assert.equal(await held.late.promise, "fenced");
    assert.deepEqual(await rendersOf(p), { rows: [], published: [] });
  } finally {
    held.gate.done();
    await worker.stop();
  }
});

test("a cancellation during the admission waits for it, finds the render and cancels it", async (t) => {
  const { p, id, cancel } = await admitted(t);
  const held = new HeldRenderPort("after its write"),
    worker = runWorker(held);
  try {
    await held.entered.promise;
    const cancelled = cancel();
    // It waits for the run row, which the admission holds.
    assert.equal(await Promise.race([cancelled, delay(300, "waiting")]), "waiting");
    held.gate.done();
    assert.equal((await cancelled).status, 201);
    assert.equal((await stateOf(id)).state, "Cancelled");
    await eventually(
      async () => (await rendersOf(p)).rows[0]?.status === "Cancelled",
      "the render was not cancelled",
    );
  } finally {
    held.gate.done();
    await worker.stop();
  }
  const { rows } = await rendersOf(p);
  assert.deepEqual([rows.length, rows[0].bound], [1, true]);
});

/** The worker is lost after the commit of the admission and before the render is on the queue. */
async function lostBeforePublication(t) {
  const run = await admitted(t);
  const publishing = signalled();
  const port = new QueueTimelineRenderPort(pool, queue, RENDER_VERSION);
  port.publish = () => {
    publishing.done();
    return new Promise(() => undefined);
  };
  // Renewed at half of this time, so the message comes back after the five seconds of the run lease,
  // as it does with the 30 seconds of production.
  const worker = runWorker(port, new BullMqJobQueue(redisUrl, { lockDurationMs: 12_000 }));
  await publishing.promise;
  await worker.stop();
  const { rows, published } = await rendersOf(run.p);
  assert.deepEqual(
    [rows.map(({ status, bound }) => ({ status, bound })), published],
    [[{ status: "Queued", bound: true }], []],
  );
  return { ...run, render: rows[0].id };
}

test("the next worker publishes a render that a lost one had stored, and the run completes", async (t) => {
  const { p, id, render } = await lostBeforePublication(t);
  const worker = runWorker(),
    stop = new AbortController();
  let rendering;
  try {
    await eventually(
      async () => (await rendersOf(p)).published.length > 0,
      "the render was not published",
    );
    rendering = renderer(stop.signal);
    assert.equal((await ended(id)).state, "Completed");
  } finally {
    stop.abort();
    await worker.stop();
    await rendering;
  }
  const { rows, published } = await rendersOf(p);
  assert.deepEqual([rows.map((row) => row.id), published], [[render], [render]]);
});

test("a run that is cancelled after its worker was lost leaves no render to run", async (t) => {
  for (const shipped of [false, true]) {
    const { p, cancel, render } = await lostBeforePublication(t);
    assert.equal((await cancel()).status, 201);
    assert.equal((await rendersOf(p)).rows[0].status, "Queued");
    // Also a worker whose operator has turned the planner off since.
    const worker = shipped ? await startWorker(t, {}) : runWorker();
    try {
      await eventually(
        async () => (await rendersOf(p)).rows[0].status === "Cancelled",
        "the render was not cancelled",
      );
    } finally {
      await worker.stop();
    }
    const { rows, published } = await rendersOf(p);
    assert.deepEqual([rows.map((row) => row.id), published], [[render], []]);
  }
});

/** The shipped worker without a planner, with connections of its own. `request` stands before each
 * cancellation that it asks the queue for, and `cancelMs` replaces the limit of one attempt. */
function replica(request, cancelMs) {
  const own = workerPool(),
    messages = new BullMqJobQueue(redisUrl),
    renders = new BullMqJobQueue(redisUrl, { commandTimeoutMs: 1000 }),
    stop = new AbortController();
  const send = renders.requestCancel.bind(renders);
  renders.requestCancel = async (id) => {
    await request(id);
    await send(id);
  };
  // The last step of a cancellation. It connects BullMQ, whose close during that is an unhandled error.
  const discard = renders.discardQueued.bind(renders),
    discarded = [];
  renders.discardQueued = async (id, name) => {
    await discard(id, name);
    discarded.push(id);
  };
  let errors = 0;
  const running = consumeAgentRuns(
    new PostgresAgentRuns(own),
    messages,
    stop.signal,
    () => (errors += 1),
    new LedgerRenderPort(own, renders, cancelMs),
  );
  return {
    errors: () => errors,
    discarded,
    async stop() {
      stop.abort();
      await Promise.all([messages.close(true), renders.close(true)]);
      await running;
      await own.end();
    },
  };
}
/** A render that a creator asks the API for: the same job, and no run has it. */
async function renderOfCreator(p) {
  const id = newId();
  await enqueueJob(
    { jobs: new PostgresJobRepository(pool), queue, now },
    timelineRenderJob({
      id,
      actor: OWNER,
      timeline: Timeline.restore(p.snapshot),
      requestId: `req_${randomBytes(16).toString("hex")}`,
      profile: "final",
      renderVersion: RENDER_VERSION,
    }),
  );
  return id;
}
const jobStatus = async (id) =>
  (await pool.query("SELECT status FROM jobs WHERE id=$1", [id])).rows[0].status;
/** Ended runs with their renders still open, and next to them the renders that nobody may cancel: that
 * of a run which another worker has, and those of a creator in the same project and in another one. */
async function abandonedAmongOthers(t, count = 1) {
  const runs = [];
  while (runs.length <= count) {
    const run = await lostBeforePublication(t);
    // No later worker takes it.
    await pool.query(
      "UPDATE agent_runs SET lease_until=clock_timestamp()+interval '10 minutes' WHERE id=$1",
      [run.id],
    );
    runs.push(run);
  }
  const [live, ...ended] = runs;
  for (const { cancel } of ended) assert.equal((await cancel()).status, 201);
  const others = [
    live.render,
    await renderOfCreator(ended[0].p),
    await renderOfCreator(await project()),
  ];
  return {
    live,
    ended,
    async othersUntouched() {
      for (const id of others) {
        assert.equal(await jobStatus(id), "Queued");
        assert.equal(await queue.isCancelRequested(id), false);
      }
    },
  };
}

test("render cancellations that get no answer hold up no other run on any replica", async (t) => {
  const { live, ended: abandoned, othersUntouched } = await abandonedAmongOthers(t, 2);
  const renders = abandoned.map(({ render }) => render).sort();
  const gate = signalled(),
    requests = [];
  const hold = async (id) => {
    requests.push(id);
    await gate.promise;
  };
  const replicas = [replica(hold, 8000), replica(hold, 8000)],
    errors = () => replicas.map((each) => each.errors());
  try {
    // Each replica is held by a render of its own.
    await eventually(() => requests.length === 2, "a replica did not ask for a cancellation");
    assert.deepEqual([...requests].sort(), renders);
    const runs = new PostgresAgentRuns(pool);
    // One run waits for the unfinished run of its timeline until its own deadline, which only the
    // publisher sees. The other one can start at once.
    const { rows } = await pool.query(
      "SELECT state_sha256 AS sha256 FROM editing_timelines WHERE id=$1",
      [live.p.timelineId],
    );
    const expired = await runs.start(OWNER, live.p.id, asking({ ...live.p, ...rows[0] }), newId());
    await pool.query("UPDATE agent_runs SET deadline_at_ms=created_at_ms WHERE id=$1", [
      expired.id,
    ]);
    const p = await project();
    const fresh = await runs.start(OWNER, p.id, asking(p), newId());
    const settled = async () => (await runs.get(OWNER, live.p.id, expired.id)).stopReason;
    await eventually(async () => (await settled()) !== null, "the expired run was not settled");
    assert.equal(await settled(), "DEADLINE_EXCEEDED");
    assert.equal((await ended(fresh.id)).stop_reason, "PLANNER_NOT_CONFIGURED");
    // Both cancellations still wait: an attempt that ends without an answer is an error.
    assert.deepEqual([requests.length, errors()], [2, [0, 0]]);

    // The attempts end, later ones ask again, and an answer lets them finish.
    await eventually(() => requests.length > 2, "no cancellation was repeated");
    for (const render of renders) assert.equal(await jobStatus(render), "Queued");
    gate.done();
    await eventually(
      () => replicas.flatMap(({ discarded }) => discarded).length === renders.length,
      "a cancellation did not finish",
    );
    for (const render of renders) assert.equal(await jobStatus(render), "Cancelled");
  } finally {
    gate.done();
    await Promise.all(replicas.map((each) => each.stop()));
  }
  assert.ok(errors().some((count) => count > 0));
  assert.deepEqual([...new Set(requests)].sort(), renders);
  for (const { p, render } of abandoned)
    assert.equal((await rendersOf(p)).published.includes(render), false);
  await othersUntouched();
});

test("two replicas cancel an abandoned render once, and lock no run meanwhile", async (t) => {
  const {
    ended: [abandoned],
    othersUntouched,
  } = await abandonedAmongOthers(t);
  const gate = signalled(),
    requests = [];
  const hold = async (id) => {
    requests.push(id);
    await gate.promise;
  };
  const replicas = [replica(hold), replica(hold)];
  try {
    await eventually(() => requests.length === 1, "no replica asked for the cancellation");
    // Long enough for the other replica to look, and shorter than the limit of one attempt.
    await delay(1300);
    // The row of the ended run is free, and the run still cannot be taken again.
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT id FROM agent_runs WHERE id=$1 FOR UPDATE NOWAIT", [abandoned.id]);
    } finally {
      await db.query("ROLLBACK");
      db.release();
    }
    assert.equal(await new PostgresAgentRuns(pool, planner.permit).claim(abandoned.id), null);
    assert.equal(requests.length, 1);
    gate.done();
    await eventually(
      async () => (await jobStatus(abandoned.render)) === "Cancelled",
      "the render was not cancelled",
    );
    await delay(2500);
  } finally {
    gate.done();
    await Promise.all(replicas.map((each) => each.stop()));
  }
  assert.deepEqual([requests, replicas.map((each) => each.errors())], [[abandoned.render], [0, 0]]);
  await othersUntouched();
});

/** The render port of a worker, with one connection of its own. `calls` has what it asks the queue for,
 * and `request` stands before each cancellation. Nobody repeats an attempt here. */
function cancelling(t, { queryMs = 2000, request = async () => undefined } = {}) {
  const own = new Pool({
    connectionString: config.databaseUrl,
    max: 1,
    ...(queryMs ? { query_timeout: queryMs } : {}),
  });
  const renders = new BullMqJobQueue(redisUrl, { commandTimeoutMs: 1000 }),
    calls = [];
  for (const name of ["requestCancel", "discardQueued", "enqueue"]) {
    const send = renders[name].bind(renders);
    renders[name] = async (...input) => {
      calls.push(name);
      if (name === "requestCancel") await request();
      await send(...input);
    };
  }
  t.after(async () => {
    await renders.close(true);
    await own.end();
  });
  const port = new LedgerRenderPort(own, renders);
  return {
    calls,
    pool: own,
    cancel: ({ id, p, render, generation }) => port.cancel(id, p.id, render, generation),
    backend: async () => (await own.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
  };
}
const generationOf = async (id) =>
  (await pool.query("SELECT generation FROM agent_runs WHERE id=$1", [id])).rows[0].generation;
/** The row of a job with its version, which every write changes. */
const ledgerRow = async (id) =>
  (await pool.query("SELECT xmin::text AS version,status,updated_at FROM jobs WHERE id=$1", [id]))
    .rows[0];
/** Whether another session gets the lock of the run at once. */
async function lockIsFree(id) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    return (
      await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,231)) AS free", [id])
    ).rows[0].free;
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
}
/** Another transaction that has the row of a job. `waiting` counts the statements that it holds up. */
async function rowHeld(render) {
  const db = await pool.connect();
  await db.query("BEGIN");
  const { pid } = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0];
  await db.query("SELECT id FROM jobs WHERE id=$1 FOR UPDATE", [render]);
  let held = true;
  return {
    waiting: async () =>
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
          [pid],
        )
      ).rows[0].n,
    /** Ends the transaction, with `change` as its last statement if there is one. */
    async release(change) {
      if (!held) return;
      held = false;
      if (change) await db.query(change, [render]);
      await db.query(change ? "COMMIT" : "ROLLBACK");
      db.release();
    },
  };
}
/** One attempt, its error and its time. */
async function attempted(work) {
  const started = performance.now();
  const error = await work().then(
    () => null,
    (reason) => reason,
  );
  return { error, ms: performance.now() - started };
}
/** A repeated cancellation ends the render once, and one more changes nothing. */
async function cancelsOnce(worker, run) {
  worker.calls.length = 0;
  await worker.cancel(run);
  const row = await ledgerRow(run.render);
  assert.equal(row.status, "Cancelled");
  await worker.cancel(run);
  assert.deepEqual(await ledgerRow(run.render), row);
  assert.deepEqual(worker.calls, ["requestCancel", "discardQueued"]);
}

test("a cancellation that waits for the row of the job ends in PostgreSQL too, and writes nothing later", async (t) => {
  const { ended: abandoned, othersUntouched } = await abandonedAmongOthers(t, 3);
  for (const [index, { name, queryMs, redisMs }] of [
    { name: "with the client limit of the worker", queryMs: 2000, redisMs: 0 },
    { name: "without a client limit", queryMs: 0, redisMs: 0 },
    // A full limit for the row would go past the end of the work, which is 250 ms before the attempt.
    { name: "after a slow Redis", queryMs: 0, redisMs: 1600 },
  ].entries())
    await t.test(name, async (t) => {
      const run = { ...abandoned[index], generation: await generationOf(abandoned[index].id) };
      const worker = cancelling(t, { queryMs, request: () => delay(redisMs) });
      const pid = await worker.backend(),
        before = await ledgerRow(run.render);
      const row = await rowHeld(run.render);
      try {
        const started = performance.now();
        const attempt = attempted(() => worker.cancel(run));
        await eventually(async () => (await row.waiting()) === 1, "the cancellation did not wait");
        assert.equal(await queue.isCancelRequested(run.render), true);
        const { error, ms } = await attempt;
        // The server ended it.
        assert.equal(error?.code, "55P03", String(error));
        assert.ok(ms < 2750, `the attempt took ${ms} ms`);
        assert.equal(await row.waiting(), 0);
        assert.equal(await lockIsFree(run.id), true);
        // The row is still held after the time of the attempt, and nobody waits for it.
        await delay(Math.max(0, 3200 - (performance.now() - started)));
        assert.equal(await row.waiting(), 0);
      } finally {
        await row.release();
      }
      await delay(500);
      assert.deepEqual(await ledgerRow(run.render), before);
      assert.equal(before.status, "Queued");
      // The rollback was confirmed, so the worker keeps its connection.
      assert.equal(await worker.backend(), pid);
      await cancelsOnce(worker, run);
    });
  await othersUntouched();
});

test("a queue request that is answered after the end of the attempt writes nothing", async (t) => {
  const {
    ended: [abandoned],
    othersUntouched,
  } = await abandonedAmongOthers(t);
  const run = { ...abandoned, generation: await generationOf(abandoned.id) };
  const answer = signalled();
  const worker = cancelling(t, { request: () => answer.promise });
  const pid = await worker.backend(),
    before = await ledgerRow(run.render);
  const { error, ms } = await attempted(() => worker.cancel(run));
  assert.equal(error?.code, "transport_unknown", String(error));
  assert.ok(ms < 3500, `the attempt took ${ms} ms`);
  assert.equal(await lockIsFree(run.id), true);
  assert.equal(await queue.isCancelRequested(run.render), false);
  answer.done();
  await eventually(() => queue.isCancelRequested(run.render), "the late request was not sent");
  await delay(500);
  assert.deepEqual(await ledgerRow(run.render), before);
  assert.deepEqual([worker.calls, before.status], [["requestCancel"], "Queued"]);
  assert.equal(await worker.backend(), pid);
  await cancelsOnce(worker, run);
  await othersUntouched();
});

test("a render that ends while its cancellation is under way keeps its result", async (t) => {
  const {
    ended: [abandoned],
    othersUntouched,
  } = await abandonedAmongOthers(t);
  const run = { ...abandoned, generation: await generationOf(abandoned.id) };
  const worker = cancelling(t);
  const row = await rowHeld(run.render);
  let attempt;
  try {
    attempt = attempted(() => worker.cancel(run));
    await eventually(async () => (await row.waiting()) === 1, "the cancellation did not wait");
  } finally {
    await row.release("UPDATE jobs SET status='Completed' WHERE id=$1");
  }
  assert.equal((await attempt).error, null);
  assert.equal(await jobStatus(run.render), "Completed");
  assert.deepEqual(worker.calls, ["requestCancel"]);
  assert.equal(await lockIsFree(run.id), true);
  await othersUntouched();
});

test("the cancellation port refuses a run that is not ended, and what is not the render of the run", async (t) => {
  const {
    live,
    ended: [stale, elsewhere, foreign],
    othersUntouched,
  } = await abandonedAmongOthers(t, 3);
  const worker = cancelling(t);
  // Each case has a run, and so a lock, of its own. No worker looks for abandoned renders here.
  for (const [name, run, wrong] of [
    ["a run that has not ended", live, {}],
    ["an older generation", stale, { generation: (await generationOf(stale.id)) - 1 }],
    ["another project", elsewhere, { p: live.p }],
    ["the render of another run", foreign, { render: live.render }],
  ]) {
    const right = { ...run, generation: await generationOf(run.id) };
    const before = await ledgerRow(run.render);
    assert.equal(await lockIsFree(run.id), true, `${name}: the lock was not free before`);
    const { error } = await attempted(() => worker.cancel({ ...right, ...wrong }));
    assert.equal(error?.code, "not_found", `${name}: ${error ?? "was not refused"}`);
    assert.equal(await lockIsFree(run.id), true, `${name}: the refusal kept the lock`);
    assert.deepEqual(worker.calls, [], `${name}: the queue was asked`);
    assert.deepEqual(await ledgerRow(run.render), before, `${name}: the job was changed`);
    assert.equal(await queue.isCancelRequested(run.render), false, name);
  }
  for (const run of [stale, elsewhere, foreign])
    await cancelsOnce(worker, { ...run, generation: await generationOf(run.id) });
  await othersUntouched();
});

test("a cancellation leaves a render alone that another worker is cancelling", async (t) => {
  const {
    ended: [abandoned],
    othersUntouched,
  } = await abandonedAmongOthers(t);
  const run = { ...abandoned, generation: await generationOf(abandoned.id) };
  const asked = signalled(),
    answer = signalled();
  const holder = cancelling(t, {
      request: () => {
        asked.done();
        return answer.promise;
      },
    }),
    contender = cancelling(t);
  const before = await ledgerRow(run.render);
  const first = attempted(() => holder.cancel(run));
  try {
    await asked.promise;
    assert.equal(await lockIsFree(run.id), false);
    // It returns while the first one still waits for its answer.
    await contender.cancel(run);
    assert.equal(await lockIsFree(run.id), false);
    assert.deepEqual([holder.calls, contender.calls], [["requestCancel"], []]);
    assert.deepEqual(await ledgerRow(run.render), before);
    assert.equal(await queue.isCancelRequested(run.render), false);
  } finally {
    answer.done();
  }
  assert.equal((await first).error, null);
  const row = await ledgerRow(run.render);
  assert.equal(row.status, "Cancelled");
  // Its lock is free again, and there is nothing left to do.
  await contender.cancel(run);
  assert.deepEqual(await ledgerRow(run.render), row);
  assert.deepEqual([holder.calls, contender.calls], [["requestCancel", "discardQueued"], []]);
  await othersUntouched();
});

/** Everything that this test left behind, as text: logs, spans, metrics, every table and Redis. */
async function traces() {
  const text = [logs.join("")];
  text.push(
    JSON.stringify(
      telemetry
        .spans()
        .map((span) => [
          span.name,
          span.attributes,
          span.events,
          span.status,
          span.resource.attributes,
        ]),
    ),
  );
  text.push(await telemetry.metricsText());
  const tables = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
  );
  for (const { table_name: name } of tables.rows)
    text.push(
      `${name} ${JSON.stringify((await pool.query(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`)).rows)}`,
    );
  await withRedis(async (client) => {
    for (const key of await client.keys("*")) {
      const type = await client.type(key);
      const read = {
        string: () => client.get(key),
        hash: () => client.hgetall(key),
        list: () => client.lrange(key, 0, -1),
        set: () => client.smembers(key),
        zset: () => client.zrange(key, 0, -1),
        stream: () => client.xrange(key, "-", "+"),
      }[type];
      text.push(`${key} ${JSON.stringify(await read?.())}`);
    }
  });
  return text;
}

test("the key is in no log, span, metric, table, queue or answer, and a failing call adds nothing", async (t) => {
  const api = await serve(t, new PostgresAgentRuns(pool, planner.permit, planner));
  const stops = [];
  const answersOfApi = [];
  // The provider repeats the key in the body of each of these answers.
  const failures = [
    ["a refused key", { status: 401 }, "PROVIDER_UNAVAILABLE", 1],
    [
      "a redirect",
      { status: 307, headers: { location: `${endpoint}/other` } },
      "PROVIDER_UNAVAILABLE",
      1,
    ],
    [
      "too many requests",
      { status: 429, headers: { "retry-after": "0" } },
      "PROVIDER_UNAVAILABLE",
      3,
    ],
    ["an error of the server", { status: 500 }, "PROVIDER_UNAVAILABLE", 1],
  ];
  const errors = await withWorker(async () => {
    for (const [name, answer, stop, calls] of failures) {
      const p = await project();
      received = [];
      script = () => answer;
      const run = await api(`/${p.id}/agent-runs`, asking(p, target));
      assert.equal(run.status, 201);
      assert.equal((await ended(run.body.id)).state, "Failed", name);
      assert.equal(received.length, calls, name);
      for (const part of ["", "/audit", "/export"]) {
        const read = await api(`/${p.id}/agent-runs/${run.body.id}${part}`);
        assert.equal(read.status, 200);
        answersOfApi.push(JSON.stringify(read.body));
        if (part === "/audit") AgentAuditPageSchema.parse(read.body);
        if (part === "") stops.push([name, read.body.planning.stopReason, stop]);
      }
      // Nothing was edited and nothing is rendered.
      const { rows } = await pool.query("SELECT state_sha256 FROM editing_timelines WHERE id=$1", [
        p.timelineId,
      ]);
      assert.equal(rows[0].state_sha256, p.sha256);
    }
  });
  assert.equal(errors, 0);
  for (const [name, actual, expected] of stops) assert.equal(actual, expected, name);

  const everything = [...(await traces()), ...answersOfApi];
  // The search finds what is there, so it would find the key.
  for (const [present, where] of [
    [OWNER, "agent_runs "],
    ["anthropic-list-2026-12-30", "agent_model_calls "],
    ["render.remotion", "jobs "],
  ])
    assert.ok(
      everything.some((text) => text.startsWith(where) && text.includes(present)),
      where,
    );
  assert.ok(telemetry.spans().length > 0);
  assert.ok(everything.some((text) => text.includes("bull")));
  for (const secret of [KEY, Buffer.from(KEY).toString("base64"), "x-api-key"])
    for (const text of everything) assert.equal(text.includes(secret), false, text.slice(0, 40));
});

/** The shipped process, with a guard that lets it connect to the loopback interface only. */
async function startWorker(t, env) {
  const log = path.join(directory, `${newId()}.log`);
  await writeFile(log, "");
  const child = spawn(
    process.execPath,
    ["--require", path.join(import.meta.dirname, "support/loopback-only.cjs"), "dist/index.js"],
    {
      cwd: path.join(root, "workers/agent-worker"),
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: config.databaseUrl,
        REDIS_URL: redisUrl,
        LOOPBACK_ONLY_LOG: log,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => (output += chunk.toString()));
  const exited = once(child, "exit");
  t.after(() => child.kill("SIGKILL"));
  return {
    output: () => output,
    async stop() {
      child.kill("SIGTERM");
      await exited;
      logs.push(output);
      return (await readFile(log, "utf8")).trim().split("\n");
    },
  };
}
/** Every target of the process is PostgreSQL or Redis. */
function onlyServices(targets) {
  const allowed = [config.databaseUrl, redisUrl].map((url) => {
    const { hostname, port } = new URL(url);
    return `connect ${hostname}:${port}`;
  });
  assert.ok(targets.length > 0);
  assert.deepEqual(
    targets.filter((line) => !allowed.includes(line) && !line.startsWith("lookup localhost")),
    [],
  );
}

test("without a planner a run ends as before, a revision is refused, and nobody is called", async (t) => {
  const p = await project();
  received = [];
  // A run that a configured planner had admitted before the operator turned it off.
  const before = await new PostgresAgentRuns(pool, planner.permit, planner).start(
    OWNER,
    p.id,
    asking(p, target),
    newId(),
  );
  const api = await serve(t, new PostgresAgentRuns(pool));
  const run = await api(`/${p.id}/agent-runs`, asking(p, target));
  assert.equal(run.status, 201);
  assert.deepEqual(run.body.runtime, { driver: "infrastructure-v1", planner: "not_configured" });
  const revision = await api(
    `/${p.id}/agent-runs`,
    asking(p, { revision: { request: "Louder", creativity: "balanced" } }),
  );
  assert.deepEqual([revision.status, revision.body.code], [503, "PLANNER_NOT_CONFIGURED"]);

  // Compose passes the unset variables as empty strings.
  const child = await startWorker(t, {
    EDITAGENT_PLANNER_PROVIDER: "",
    EDITAGENT_PLANNER_MODEL: "",
    EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "",
    EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: "",
    EDITAGENT_ANTHROPIC_API_KEY_FILE: "",
    EDITAGENT_RENDER_VERSION: "",
  });
  for (const id of [run.body.id, before.id]) {
    const { state, stop_reason: reason } = await ended(id);
    assert.deepEqual([state, reason], ["Failed", "PLANNER_NOT_CONFIGURED"]);
  }
  onlyServices(await child.stop());
  assert.match(child.output(), /"component":"planner:not_configured"/);
  assert.equal(received.length, 0);
});

test("the shipped worker starts with a key file, and drives no run of another profile", async (t) => {
  const file = path.join(directory, "key");
  await writeFile(file, `${KEY}\n`, { mode: 0o400 });
  received = [];
  const p = await project();
  // The profile of a test server is not the one of the provider, so this worker must refuse the run.
  // The guard of the process would stop it as well.
  const other = await new PostgresAgentRuns(pool, planner.permit, planner).start(
    OWNER,
    p.id,
    asking(p, target),
    newId(),
  );
  assert.notEqual(planner.profileSha256, configuredPlanner(settings).profileSha256);
  const child = await startWorker(t, {
    EDITAGENT_PLANNER_PROVIDER: "anthropic",
    EDITAGENT_ANTHROPIC_API_KEY_FILE: file,
    EDITAGENT_RENDER_VERSION: RENDER_VERSION,
  });
  const { state, stop_reason: reason } = await ended(other.id);
  assert.deepEqual([state, reason], ["Failed", "INTERNAL"]);
  onlyServices(await child.stop());
  assert.match(child.output(), /"component":"anthropic:claude-sonnet-5-5"/);
  for (const secret of [KEY, file]) assert.equal(child.output().includes(secret), false);
  assert.equal(received.length, 0);
});
