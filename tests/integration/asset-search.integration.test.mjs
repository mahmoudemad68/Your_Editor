/** US-412: the asset search from the tool call to the ranked assets, with the real queue, database,
 * AI worker and embedding models. The starter pack is imported without its encoded files: a clip is
 * the one frame that the media sandbox would take from it. The media worker has tests for the rest. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import {
  SPDX_LICENSE_IDS,
  assetId,
  createUuidV7,
  instant,
} from "../../packages/domain/dist/index.js";
import {
  BullMqJobQueue,
  PostgresJobRepository,
  RedisJobEventPublisher,
  cancelJob,
  enqueueJob,
} from "../../packages/job-queue/dist/index.js";
import {
  ASSET_QUERY_JOB_TYPE,
  ASSET_QUERY_QUEUE,
  ASSET_SEARCH_TOOL,
  PostgresAssetSearch,
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  ToolError,
  ToolExecutor,
  ToolRegistry,
  registerAssetSearchTool,
} from "../../packages/tool-sdk/dist/index.js";
import { generateStarterPack } from "../../tools/assets/generate-starter-pack.mjs";
import { startPostgres, startRedis } from "./support/containers.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "workers/media-worker/package.json"));
const { parseAssetPack } = require("./dist/application/asset-pack.js");
const { importAssetPack } = require("./dist/application/import-asset-pack.js");
const { PostgresAssetFrames } = require("./dist/infrastructure/postgres-asset-frames.js");
const { PostgresAssetRepository } = require("./dist/infrastructure/postgres-asset-repository.js");
const { queries } = JSON.parse(
  readFileSync(path.join(root, "tests/fixtures/asset-search/queries-v1.json"), "utf8"),
);

const newId = () => createUuidV7(Date.now(), randomBytes(10));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const [owner, stranger, project] = [newId(), newId(), newId()];
const OTHER_REVISION = "f".repeat(40);
const cleanup = [];
let pool, deps, executor, worker, workerEnv, assets;

function startWorker() {
  const child = spawn(
    path.join(root, "workers/ai-worker/.venv/bin/python"),
    [
      "-c",
      `import asyncio,os,signal
from pathlib import Path
from editagent_ai_worker.composition.asset_search import serve_asset_search
from editagent_ai_worker.infrastructure.embedding_model import verify_embedding_models
async def run():
 stop=asyncio.Event()
 asyncio.get_running_loop().add_signal_handler(signal.SIGTERM,stop.set)
 models=verify_embedding_models(Path(os.environ["MODELS"]))
 await serve_asset_search(os.environ["REDIS_URL"],os.environ["DATABASE_URL"],models,stop)
asyncio.run(run())`,
    ],
    { env: workerEnv, stdio: ["ignore", "inherit", "inherit"] },
  );
  const ended = new Promise((resolve) => child.once("exit", resolve));
  return {
    ended,
    stop: async () => {
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 10_000);
      const code = await ended;
      globalThis.clearTimeout(forced);
      return code;
    },
  };
}
/** The frame of the media worker: from the middle of the clip, and stretched to a square. */
function drawFrame(clip, seed, output) {
  const colors = clip.colors.map((color, index) => `c${index}=0x${color}`).join(":");
  // prettier-ignore
  const drawn = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-v", "error",
    "-nostdin", "-f", "lavfi", "-ss", "2", "-i",
    `gradients=size=${clip.width / 4}x${clip.height / 4}:rate=30:duration=4` +
      `:nb_colors=${clip.colors.length}:${colors}:type=${clip.type}:speed=${clip.speed}:seed=${seed}`,
    "-frames:v", "1", "-vf", `scale=${clip.width}:${clip.height},scale=224:224`,
    "-pix_fmt", "rgb24", "-f", "rawvideo", output], { timeout: 60_000, encoding: "utf8" });
  assert.equal(drawn.status, 0, drawn.stderr);
}
async function importStarterPack() {
  const directory = mkdtempSync(path.join(tmpdir(), "us412-pack-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const sizes = new Map();
  const manifest = generateStarterPack(directory, {
    encodeAudio: (pcm, output) =>
      writeFileSync(output, createHash("sha256").update(pcm).digest("hex")),
    encodeClip: (clip, seed, output) => {
      drawFrame(clip, seed, output);
      sizes.set(output, { width: clip.width, height: clip.height });
    },
  });
  // The sounds are hashes with made-up durations, so there is no loop that the import could measure.
  const pack = globalThis.structuredClone(manifest);
  for (const { music } of pack.assets) delete music?.loop;
  let sounds = 0;
  const picture = { videoCodec: null, audioCodec: null, sampleRate: null, audioChannels: null };
  const sound = { width: null, height: null, videoCodec: null, audioCodec: "aac" };
  const measured = (category, file) =>
    category === "icon"
      ? { ...picture, mimeType: "image/svg+xml", durationUs: null, width: 24, height: 24 }
      : category === "broll"
        ? {
            ...picture,
            ...sizes.get(file),
            mimeType: "video/mp4",
            durationUs: 4_000_000n,
            videoCodec: "h264",
          }
        : {
            ...sound,
            mimeType: "audio/mp4",
            sampleRate: 48_000,
            audioChannels: 2,
            // Every sound has another duration, for the duration filter.
            durationUs: BigInt(++sounds) * 500_000n,
          };
  const results = await importAssetPack(
    parseAssetPack(pack, "first_party"),
    globalThis.AbortSignal.timeout(120_000),
    {
      files: {
        stage: async (name) => {
          const filePath = path.join(directory, name);
          const content = readFileSync(filePath);
          return {
            filePath,
            contentSha256: createHash("sha256").update(content).digest("hex"),
            byteSize: content.length,
            release: async () => undefined,
          };
        },
      },
      validator: {
        validate: async (category, file) => ({
          technical: measured(category, file),
          validator: "0".repeat(64),
        }),
      },
      objects: { put: async () => undefined },
      assets: new PostgresAssetRepository(pool),
      capture: { capture: async (file) => readFileSync(file) },
      frames: new PostgresAssetFrames(pool),
      music: { sample: async () => assert.fail("Nothing here has a loop") },
      now: () => instant(BigInt(Date.now())),
      newId: () => assetId(newId()),
    },
  );
  assert.deepEqual([...new Set(results.map(({ status }) => status))], ["imported"]);
}
/** Every asset has a vector of the model of today for its text, and one for its frame. */
async function indexed() {
  const { rows } = await pool.query(
    `WITH e AS (SELECT * FROM asset_embeddings WHERE revision <> $1)
     SELECT count(*)::int AS missing FROM assets a WHERE
       NOT EXISTS (SELECT 1 FROM e WHERE e.asset_id = a.id AND e.kind = 'text')
       OR (EXISTS (SELECT 1 FROM asset_frames f WHERE f.asset_id = a.id) AND
         NOT EXISTS (SELECT 1 FROM e WHERE e.asset_id = a.id AND e.kind = 'image'))`,
    [OTHER_REVISION],
  );
  return rows[0].missing === 0;
}
async function eventually(check, what, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await delay(100);
  }
}
const call = (input, change = {}) => ({
  ...ASSET_SEARCH_TOOL,
  callerId: owner,
  projectId: project,
  resource: { kind: "project", id: project },
  input: { query: "calm", category: "broll", limit: 20, ...input },
  ...change,
});
async function search(input) {
  const { output } = await executor.execute(call(input));
  for (const { assetId: found, category } of output.assets) {
    assert.ok(assets.has(found));
    assert.equal(category, input.category ?? "broll");
  }
  return output;
}
const count = (keep) => [...assets.values()].filter(keep).length;
const queryRows = async () =>
  (await pool.query("SELECT count(*)::int AS n FROM asset_search_queries")).rows[0].n;

before(
  async () => {
    const services = {};
    let base = process.env.DATABASE_URL;
    if (!base) {
      services.postgres = await startPostgres();
      cleanup.push(() => services.postgres.close());
      base = services.postgres.url;
    }
    let redis = process.env.REDIS_URL;
    if (!redis) {
      services.redis = await startRedis();
      cleanup.push(() => services.redis.close());
      redis = services.redis.url;
    }
    // The queue has a fixed name, so a shared Redis needs a database of its own.
    const redisUrl = new URL(redis);
    redisUrl.pathname = "/9";
    const admin = new Pool({ connectionString: base });
    cleanup.push(() => admin.end());
    const name = `asset_search_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    cleanup.push(() => admin.query(`DROP DATABASE ${name} WITH (FORCE)`));
    const databaseUrl = new URL(base);
    databaseUrl.pathname = `/${name}`;
    pool = new Pool({ connectionString: databaseUrl.href });
    cleanup.push(() => pool.end());
    const migrations = path.join(root, "apps/api/migrations");
    for (const file of (await readdir(migrations)).filter((f) => f.endsWith(".sql")).sort())
      await pool.query(await readFile(path.join(migrations, file), "utf8"));
    for (const id of [owner, stranger])
      await pool.query(
        "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES ($1,$2,'$argon2id$test',0,0)",
        [id, `${id}@example.com`],
      );
    await pool.query("INSERT INTO projects(id,name,created_at,updated_at) VALUES ($1,'t',0,0)", [
      project,
    ]);
    await pool.query("INSERT INTO project_memberships VALUES ($1,$2,'owner',0)", [project, owner]);

    const events = new RedisJobEventPublisher(pool, redisUrl.href);
    const queue = new BullMqJobQueue(redisUrl.href, { events });
    cleanup.push(async () => {
      await queue.close();
      await events.close();
    });
    deps = {
      jobs: new PostgresJobRepository(pool),
      queue,
      now: () => instant(BigInt(Date.now())),
      newAttemptId: newId,
    };
    const authority = new PostgresToolAuthority(pool, async () => {
      throw new ToolError("missing_timeline");
    });
    executor = new ToolExecutor(
      registerAssetSearchTool(
        new ToolRegistry(),
        new PostgresAssetSearch(pool, {
          enqueue: (input) => enqueueJob(deps, input),
          cancel: (id) => cancelJob(deps, id),
        }),
      ),
      authority,
      new PostgresToolAuditRepository(pool, 0),
    );
    await importStarterPack();
    // The license cases change one asset instead of importing a new one each.
    await pool.query("ALTER TABLE assets DISABLE TRIGGER assets_immutable");
    const { rows } = await pool.query("SELECT * FROM assets");
    assets = new Map(rows.map((row) => [row.id, row]));
    workerEnv = {
      PATH: process.env.PATH,
      DATABASE_URL: databaseUrl.href,
      REDIS_URL: redisUrl.href,
      MODELS: path.join(root, ".local/embedding-models"),
    };
    worker = startWorker();
    cleanup.push(() => worker.stop());
    await eventually(indexed, "the vectors of the starter pack");
  },
  { timeout: 600_000 },
);
after(
  async () => {
    for (const close of cleanup.reverse()) await close();
  },
  { timeout: 60_000 },
);

test("AC1: the precision of the first five assets is at least 0.6 in both languages", async (t) => {
  assert.ok(queries.length >= 30);
  const scores = [];
  for (const { language, category, query, relevant } of queries) {
    const { assets: found, notIndexed } = await search({ query, category, limit: 5 });
    assert.deepEqual([found.length, notIndexed], [5, 0]);
    const correct = found.filter(({ assetId: id }) => {
      const { name, tags, moods } = assets.get(id);
      return (
        (relevant.tags ?? []).some((tag) => tags.includes(tag) || moods?.includes(tag)) ||
        (relevant.names ?? []).some((pattern) =>
          pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
        )
      );
    });
    scores.push({ language, category, precision: correct.length / 5 });
  }
  const mean = (keep) => {
    const kept = scores.filter(keep);
    return kept.reduce((sum, { precision }) => sum + precision, 0) / kept.length;
  };
  const report = {
    all: mean(() => true),
    en: mean((s) => s.language === "en"),
    ar: mean((s) => s.language === "ar"),
  };
  for (const category of new Set(scores.map((s) => s.category)))
    t.diagnostic(`P@5 ${category}: ${mean((s) => s.category === category).toFixed(3)}`);
  for (const [name, value] of Object.entries(report)) {
    t.diagnostic(`P@5 ${name}: ${value.toFixed(3)}`);
    assert.ok(value >= 0.6, `${name}: ${value}`);
  }
});

test("AC2: a search for one orientation returns every match and nothing else", async () => {
  const shapes = {
    portrait: (a) => a.width < a.height,
    landscape: (a) => a.width > a.height,
    square: (a) => a.width === a.height,
  };
  const broll = (keep) => count((a) => a.category === "broll" && keep(a));
  assert.ok(broll(shapes.portrait) > 0 && broll(shapes.landscape) > 0);
  // Without a filter the best matches of this text have both shapes.
  const query = "a wide horizontal landscape of soft blue colors";
  const open = await search({ query });
  assert.ok(new Set(open.assets.map((a) => a.orientation)).size > 1);
  for (const [orientation, fits] of Object.entries(shapes)) {
    const { assets: found } = await search({ query, orientation });
    assert.equal(found.length, Math.min(20, broll(fits)), orientation);
    for (const asset of found) {
      assert.equal(asset.orientation, orientation);
      assert.ok(fits(assets.get(asset.assetId)));
    }
  }
  // A sound has no orientation, so no sound matches one.
  const none = await search({ query, category: "music", orientation: "portrait" });
  assert.deepEqual([none.assets, none.notIndexed], [[], 0]);
});

test("AC2: durations and licenses filter before the limit cuts", async () => {
  const sounds = [...assets.values()]
    .filter((a) => a.category === "sound_effect")
    .sort((a, b) => Number(a.duration_us) - Number(b.duration_us));
  const [first, last] = [sounds[3], sounds[6]];
  const { assets: between } = await search({
    query: "whoosh",
    category: "sound_effect",
    minDurationUs: first.duration_us,
    maxDurationUs: last.duration_us,
  });
  assert.deepEqual(
    new Set(between.map((a) => a.assetId)),
    new Set(sounds.slice(3, 7).map((a) => a.id)),
  );
  // The asset that fits worst is still found, also with a limit of one.
  const ranked = (await search({ query: "whoosh", category: "sound_effect" })).assets;
  const worst = ranked.at(-1);
  const one = await search({
    query: "whoosh",
    category: "sound_effect",
    limit: 1,
    minDurationUs: worst.durationUs,
    maxDurationUs: worst.durationUs,
  });
  assert.deepEqual(one.assets, [worst]);
  assert.ok(ranked.every((a, i) => i === 0 || a.score <= ranked[i - 1].score));

  const icon = [...assets.values()].find((a) => a.category === "icon").id;
  const license = (kind, id, url, attribution) =>
    pool.query(
      "UPDATE assets SET license_kind=$2, license_id=$3, license_url=$4, attribution=$5 WHERE id=$1",
      [icon, kind, id, url, attribution],
    );
  const rights = assets.get(icon);
  try {
    await license("spdx", "CC-BY-4.0", null, "A. Person");
    const { assets: credited } = await search({ category: "icon", licenses: ["CC-BY-4.0"] });
    assert.deepEqual(
      credited.map((a) => [a.assetId, a.license, a.attributionRequired]),
      [[icon, "CC-BY-4.0", true]],
    );
    await license("named", "Pixabay Content License", "https://pixabay.com/license", "A. Person");
    const named = await search({ category: "icon", licenses: ["named"] });
    assert.deepEqual(
      named.assets.map((a) => [a.assetId, a.license]),
      [[icon, "named"]],
    );
    // The name of the license is text of a pack, so it is not in the answer.
    assert.ok(!JSON.stringify(named).includes("Pixabay"));
    const free = await search({ category: "icon", licenses: ["CC0-1.0", "MIT"] });
    assert.ok(free.assets.every((a) => a.assetId !== icon));
  } finally {
    await license(rights.license_kind, rights.license_id, rights.license_url, rights.attribution);
  }
});

test("FU-209R1: an asset with a license that is refused today is never returned", async () => {
  // Rows from before migration 0039 keep their license, so this database has none of its rules.
  await pool.query("ALTER TABLE assets DROP CONSTRAINT assets_license");
  await pool.query("ALTER TABLE assets DROP CONSTRAINT assets_license_url");
  const icons = count((a) => a.category === "icon");
  const query = { query: "arrow", category: "icon" };
  const [best] = (await search({ ...query, limit: 1 })).assets;
  const { license_kind, license_id, license_url, attribution } = assets.get(best.assetId);
  const relicense = (kind, id, url, credit) =>
    pool.query(
      "UPDATE assets SET license_kind=$2, license_id=$3, license_url=$4, attribution=$5 WHERE id=$1",
      [best.assetId, kind, id, url, credit],
    );
  const site = "https://example.com/terms";
  const before = (await search(query)).assets.map((a) => a.assetId);
  for (const [kind, id, url] of [
    ["spdx", "CC-BY-NC-4.0", null],
    ["spdx", "GPL-3.0-only", null],
    ["named", "Attribution-NonCommercial 4.0", site],
    ["named", "CC BY-SA", site],
    ["named", "Editorial use license", site],
    ["named", "Free License", "https://creativecommons.org/licenses/by-nc/4.0/"],
    // Only the domain rule decodes a URL. The next asset then takes the place of this one.
    ["named", "Free License", "https://creativecommons.org/licenses/by-%6Ec/4.0/"],
    ["other", "CC0-1.0", null],
  ]) {
    if (kind === "other")
      await pool.query("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_license_kind_check");
    await relicense(kind, id, url, "A. Person");
    const label = `${kind} ${id} ${url}`;
    const { assets: found, notIndexed } = await search(query);
    assert.ok(!found.some((a) => a.assetId === best.assetId), label);
    assert.equal(found.length, Math.min(20, icons - 1), label);
    assert.equal(notIndexed, 0, label);
    const [next] = (await search({ ...query, limit: 1 })).assets;
    assert.equal(next.assetId, before[1], label);
    const asked = await search({ ...query, licenses: [...SPDX_LICENSE_IDS, "named"] });
    assert.ok(!asked.assets.some((a) => a.assetId === best.assetId), label);
  }
  await relicense(license_kind, license_id, license_url, attribution);
  assert.deepEqual(
    (await search(query)).assets.map((a) => a.assetId),
    before,
  );
});

test("a search leaves no text behind, in the database or in the queue", async () => {
  const secret = "zebra crossing at midnight";
  await search({ query: secret });
  assert.equal(await queryRows(), 0);
  const { rows } = await pool.query(
    "SELECT payload, to_jsonb(jobs)::text AS row FROM jobs WHERE job_type='asset.embed-query.v1'",
  );
  assert.ok(rows.length > 0);
  for (const { payload } of rows) assert.deepEqual(payload, { schemaVersion: 1 });
  const { rows: audit } = await pool.query(
    "SELECT to_jsonb(t)::text AS row FROM tool_executions t",
  );
  assert.ok(audit.length > 0);
  assert.ok(![...rows, ...audit].some((row) => JSON.stringify(row).includes(secret)));
});

test("a person outside the project cannot search, and nothing is stored", async () => {
  await assert.rejects(
    executor.execute(call({}, { callerId: stranger })),
    (error) => error instanceof ToolError && error.code === "denied",
  );
  assert.equal(await queryRows(), 0);
});

test("vectors of another model are not compared, and the worker replaces them", async () => {
  const [music] = [...assets.values()].filter((a) => a.category === "music");
  await worker.stop();
  await pool.query("UPDATE asset_embeddings SET revision=$2 WHERE asset_id=$1", [
    music.id,
    OTHER_REVISION,
  ]);
  // The worker is away: the search waits, stops at its signal and cleans up.
  const stop = new globalThis.AbortController();
  const waiting = executor.execute(call({ category: "music" }), stop.signal);
  await eventually(async () => (await queryRows()) === 1, "the stored query");
  stop.abort();
  await assert.rejects(waiting, (error) => error.code === "cancelled");
  assert.equal(await queryRows(), 0);

  // A query that a killed process left behind, and one that is still in use.
  const [old, fresh] = [newId(), newId()];
  for (const [id, at] of [
    [old, Date.now() - 601_000],
    [fresh, Date.now()],
  ])
    await pool.query("INSERT INTO asset_search_queries VALUES ($1,$2,'left behind',false,$3)", [
      id,
      project,
      at,
    ]);
  // A message that is not the job that was stored gets no answer.
  await enqueueJob(deps, {
    id: fresh,
    queueName: ASSET_QUERY_QUEUE,
    jobType: ASSET_QUERY_JOB_TYPE,
    idempotencyKey: `asset-query:${fresh}`,
    payload: { schemaVersion: 1 },
    subject: { kind: "project", projectId: project },
    timeoutMs: 15_000,
    maxAttempts: 2,
    backoffBaseMs: 100,
  });
  await pool.query("UPDATE jobs SET timeout_ms = 14000 WHERE id = $1", [fresh]);
  worker = startWorker();
  await eventually(indexed, "the new vector");
  const { rows } = await pool.query(
    "SELECT revision FROM asset_embeddings WHERE asset_id=$1 ORDER BY created_at DESC",
    [music.id],
  );
  assert.equal(rows.length, 2);
  await eventually(async () => (await queryRows()) === 1, "the deleted query");
  await eventually(async () => {
    const job = await pool.query("SELECT status FROM jobs WHERE id = $1", [fresh]);
    return job.rows[0].status === "Failed";
  }, "the refused message");
  assert.deepEqual((await pool.query("SELECT id, text FROM asset_search_queries")).rows, [
    { id: fresh, text: "left behind" },
  ]);
  await pool.query("DELETE FROM asset_search_queries");
  const { assets: found } = await search({ category: "music" });
  assert.equal(found.filter((a) => a.assetId === music.id).length, 1);
});

test("an asset without a vector is counted and not returned", async () => {
  // The worker runs, so only an asset that it cannot embed stays without a vector.
  await worker.stop();
  const [music] = [...assets.values()].filter((a) => a.category === "music");
  await pool.query("DELETE FROM asset_embeddings WHERE asset_id=$1", [music.id]);
  await pool.query(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
  await pool.query(`CREATE TRIGGER refuse BEFORE INSERT ON asset_embeddings
    FOR EACH ROW EXECUTE FUNCTION refuse()`);
  worker = startWorker();
  const total = count((a) => a.category === "music");
  const { assets: found, notIndexed } = await search({ category: "music" });
  assert.deepEqual([found.length, notIndexed], [Math.min(20, total - 1), 1]);
  const longer = await search({ category: "music", minDurationUs: "9000000000" });
  assert.deepEqual([longer.assets, longer.notIndexed], [[], 0]);

  // QA-412-2: the count has the license rules of the results, also the ones that only the domain has.
  await pool.query("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_license");
  await pool.query("ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_license_url");
  const clip = [...assets.values()].find((a) => a.category === "broll");
  const change = (width, height, kind, id, url, credit) =>
    pool.query(
      `UPDATE assets SET width=$2, height=$3, license_kind=$4, license_id=$5, license_url=$6,
         attribution=$7 WHERE id=$1`,
      [clip.id, width, height, kind, id, url, credit],
    );
  await pool.query("DELETE FROM asset_embeddings WHERE asset_id=$1", [clip.id]);
  for (const [url, expected] of [
    ["https://example.com/terms", 1],
    ["https://creativecommons.org/licenses/by-nc/4.0/", 0],
    ["https://creativecommons.org/licenses/by-%6Ec/4.0/", 0],
    ["https://creativecommons.org/x/../licenses/by-nc/4.0/", 0],
  ]) {
    await change(720, 720, "named", "Free License", url, "A. Person");
    const square = await search({ orientation: "square" });
    assert.deepEqual([square.assets, square.notIndexed], [[], expected], url);
  }
  await change(
    clip.width,
    clip.height,
    clip.license_kind,
    clip.license_id,
    clip.license_url,
    clip.attribution,
  );
  await pool.query("DROP TRIGGER refuse ON asset_embeddings");
});

test("QA-412-1: an expired query is deleted while the worker always has an asset to index", async () => {
  await worker.stop();
  const [music] = [...assets.values()].filter((a) => a.category === "music");
  await pool.query("DELETE FROM asset_embeddings WHERE asset_id=$1", [music.id]);
  // The vector is computed and never stored, so the sweep finds the same asset again at once.
  await pool.query("CREATE SEQUENCE swept");
  await pool.query(`CREATE FUNCTION lose() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN PERFORM nextval('swept'); RETURN NULL; END $$`);
  await pool.query(`CREATE TRIGGER lose BEFORE INSERT ON asset_embeddings
    FOR EACH ROW EXECUTE FUNCTION lose()`);
  const swept = async () =>
    Number((await pool.query("SELECT last_value FROM swept")).rows[0].last_value);
  worker = startWorker();
  await eventually(async () => (await swept()) >= 3, "the backlog");
  // The worker has already looked for expired queries once, so this needs its schedule.
  const [expired, fresh] = [newId(), newId()];
  for (const [id, at] of [
    [expired, Date.now() - 600_000],
    [fresh, Date.now()],
  ])
    await pool.query("INSERT INTO asset_search_queries VALUES ($1,$2,'left behind',false,$3)", [
      id,
      project,
      at,
    ]);
  const start = await swept();
  await eventually(async () => (await queryRows()) === 1, "the expired query", 30_000);
  assert.deepEqual((await pool.query("SELECT id FROM asset_search_queries")).rows, [{ id: fresh }]);
  assert.ok((await swept()) > start);
  assert.equal(await indexed(), false);
  await pool.query("DELETE FROM asset_search_queries");
  await pool.query("DROP TRIGGER lose ON asset_embeddings");
});
