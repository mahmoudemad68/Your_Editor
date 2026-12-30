import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  instant,
  MediaAsset,
  mediaAssetId,
  type PictureTimingEvidence,
  Project,
  type ProjectId,
  projectId,
  userId,
} from "@editagent/domain";
import { createServiceLogger } from "@editagent/shared";
import { Pool } from "pg";
import { createApiApplication } from "./create-api-application.js";
import { bindActor } from "./presentation/actor.js";
import type { MediaPreviewResponseDto } from "./presentation/media-library.dto.js";
import { ffmpegWav } from "./speech-wav-test-fixture.js";
import { DatabaseUnavailable } from "./application/database-unavailable.js";
import { SPEECH_LIMITS } from "./application/speech-budget.js";
import { createDatabasePool } from "./infrastructure/database-pool.js";
import { applyMigrations } from "./infrastructure/migrate.js";
import {
  MAX_OPEN_LOOKUPS,
  PostgresDerivedAssetReader,
} from "./infrastructure/postgres-derived-asset-reader.js";
import { PostgresMediaAssetRepository } from "./infrastructure/postgres-media-repository.js";
import { PostgresProjectRepository } from "./infrastructure/postgres-project-repository.js";
import { S3ObjectStorage } from "./infrastructure/s3-object-storage.js";

const TEST_DATABASE = `editagent_speech_${process.pid}`;
const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1)),
  VIEWER = userId(id(2)),
  STRANGER = userId(id(3));
const NOW = instant(10n);
const SECONDS = 4,
  DURATION = String(SECONDS * 1_000_000);
const PICTURE = { originUs: "500000", endUs: "3900000" };
/** Long enough for a request, and short enough to see a link expire. */
const LINK_SECONDS = 2;
const ADMIN_URL =
  process.env["DATABASE_URL"] ??
  "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
const endpoint = process.env["S3_ENDPOINT"] ?? "http://127.0.0.1:9000",
  bucket = process.env["S3_BUCKET"] ?? "editagent";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const range = (startUs: string, endUs: string) => `speech?startUs=${startUs}&endUs=${endUs}`;

/** The storage that production uses, with a record of what it was asked. */
class ObservedStorage extends S3ObjectStorage {
  readonly signed: string[] = [];
  readonly read: string[] = [];
  override async presignGet(key: string, ttl: number) {
    this.signed.push(key);
    return super.presignGet(key, ttl);
  }
  override async isStored(key: string, byteSize: bigint) {
    this.read.push(key);
    return super.isStored(key, byteSize);
  }
  override async readRange(
    ...[part, signal]: Parameters<S3ObjectStorage["readRange"]>
  ): Promise<Uint8Array | null> {
    this.read.push(part.key);
    return super.readRange(part, signal);
  }
}

describe("source speech on PostgreSQL and SeaweedFS", { concurrency: 1 }, () => {
  let pool: Pool;
  /** As in production, with shorter limits. Only the lookups of derivatives use it. */
  let lookups: Pool;
  const CONNECT_MS = 400,
    STATEMENT_MS = 1_500;
  let projects: PostgresProjectRepository;
  let media: PostgresMediaAssetRepository;
  let objects: ObservedStorage;
  let app: Awaited<ReturnType<typeof createApiApplication>>;
  let base: string;
  let next = 1000;
  const lines: string[] = [],
    stored: string[] = [];
  // Projects of this run only, because the bucket outlives the database.
  const run = Date.now() % 1_000_000_000;
  const PROJECT = projectId(id(run * 10 + 1)),
    OTHER = projectId(id(run * 10 + 2));

  before(async () => {
    const admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
    await admin.end();
    const url = new URL(ADMIN_URL);
    url.pathname = `/${TEST_DATABASE}`;
    pool = new Pool({ connectionString: url.toString() });
    await applyMigrations(pool);
    lookups = createDatabasePool({
      databaseUrl: url.toString(),
      databaseConnectTimeoutMs: CONNECT_MS,
      databaseStatementTimeoutMs: STATEMENT_MS,
    });
    for (const user of [OWNER, VIEWER, STRANGER])
      await pool.query(
        `INSERT INTO users (id, email, password_hash, failed_login_count, created_at, updated_at)
         VALUES ($1, $2, $3, 0, 10, 10)`,
        [user, `${user}@example.test`, "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"],
      );
    projects = new PostgresProjectRepository(pool);
    media = new PostgresMediaAssetRepository(pool);
    objects = new ObservedStorage({
      endpoint,
      publicEndpoint: process.env["S3_PUBLIC_ENDPOINT"] ?? endpoint,
      bucket,
      accessKeyId: process.env["S3_ACCESS_KEY_ID"] ?? "editagent",
      secretAccessKey: process.env["S3_SECRET_ACCESS_KEY"] ?? "editagent-dev-secret",
      region: process.env["S3_REGION"] ?? "us-east-1",
    });
    await objects.ensureBucket();
    await projects.save(
      Project.create(PROJECT, "Speech", OWNER, NOW).grantMembership(OWNER, VIEWER, "viewer", NOW),
      null,
    );
    await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
    app = await createApiApplication(
      {
        projects,
        media,
        derivedAssets: new PostgresDerivedAssetReader(lookups),
        objects,
        clock: { now: () => NOW },
        ids: { next: () => PROJECT },
        mediaIds: { next: () => mediaAssetId(id(++next)) },
        presignTtlSeconds: LINK_SECONDS,
        logger: createServiceLogger(
          "api",
          new Writable({
            write(chunk, _encoding, done) {
              lines.push(String(chunk));
              done();
            },
          }),
        ),
      },
      (use) =>
        use((request, _response, proceed) => {
          const actor = (request as { headers: Record<string, string> }).headers["x-test-actor"];
          if (actor) bindActor(request, userId(actor));
          proceed();
        }),
    );
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });

  after(async () => {
    await app.close();
    for (const key of stored) await objects.delete(key);
    await lookups.end();
    await pool.end();
    const admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`DROP DATABASE ${TEST_DATABASE} WITH (FORCE)`);
    await admin.end();
  });

  /** A validated video as an inspection stores it, with the evidence that it is given. */
  async function video(
    owner: ProjectId = PROJECT,
    evidence: Partial<Record<keyof PictureTimingEvidence, unknown>> | null = {},
  ): Promise<MediaAsset> {
    const n = ++next;
    const uploaded = MediaAsset.createUploaded({
      id: mediaAssetId(id(n)),
      projectId: owner,
      createdAt: NOW,
      displayFilename: `clip-${n}.mp4`,
      mimeType: "video/mp4",
      byteSize: 32,
      contentSha256: sha256(`source ${n}`),
    });
    await media.save(uploaded);
    const pictureTiming = {
      version: 1,
      sourceSha256: uploaded.contentSha256,
      derivation: "us128-v1",
      ...PICTURE,
      ...evidence,
    };
    const inspected = MediaAsset.restore({
      ...uploaded.toSnapshot(),
      inspectionStatus: "completed",
      duration: DURATION,
      container: "MP4",
      videoCodec: "h264",
      width: 320,
      height: 180,
      displayWidth: 320,
      displayHeight: 180,
      rotation: 0,
      frameRateNumerator: "30",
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
          ...(evidence === null ? {} : { pictureTiming: pictureTiming as PictureTimingEvidence }),
        },
      ],
    });
    await media.saveInspection(inspected, 0n);
    await pool.query(
      `UPDATE media_assets SET validation_status = 'validated', validation_policy_signature = $2,
         validation_source_sha256 = content_sha256, validation_checked_at = 10 WHERE id = $1`,
      [uploaded.id, "cd".repeat(32)],
    );
    const found = await media.findById(uploaded.id);
    assert.ok(found);
    return found;
  }

  /** A derivative of the asset in the database and, unless `body` is null, in the storage. */
  async function derive(
    asset: MediaAsset,
    variant: "proxy" | "asr",
    {
      parameters = {},
      body = variant === "asr" ? ffmpegWav(SECONDS * 16_000) : Buffer.from("proxy"),
      at = 10,
    }: { parameters?: Record<string, unknown>; body?: Buffer | null; at?: number } = {},
  ): Promise<string> {
    const n = ++next;
    const [kind, name, mime] =
      variant === "asr"
        ? ["extracted-audio", "asr.wav", "audio/wav"]
        : ["proxy", "proxy.mp4", "video/mp4"];
    const signature = sha256(`derivative ${n}`),
      key = `projects/${asset.projectId}/derived/${asset.id}/${kind}/${signature}/${name}`;
    await pool.query(
      `INSERT INTO derived_assets (id, media_asset_id, project_id, kind, storage_key,
         parameter_signature, mime_type, byte_size, content_sha256, metadata, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [
        id(n),
        asset.id,
        asset.projectId,
        kind,
        key,
        signature,
        mime,
        body?.length ?? 1000,
        sha256(body ?? ""),
        {
          variant,
          parameters: {
            version: "us128-v1",
            sourceSha256: asset.contentSha256,
            sourceDurationUs: DURATION,
            ...parameters,
          },
        },
        at,
      ],
    );
    if (body !== null) {
      await objects.put(key, body, mime!, sha256(body));
      stored.push(key);
    }
    return key;
  }

  const get = (
    asset: MediaAsset,
    resource: string,
    actor: string | null = OWNER,
    project: string = asset.projectId,
    signal: AbortSignal | null = null,
  ) =>
    fetch(`${base}/projects/${project}/media/${asset.id}/${resource}`, {
      signal,
      ...(actor ? { headers: { "x-test-actor": actor } } : {}),
    });
  async function preview(asset: MediaAsset, actor?: string) {
    const response = await get(asset, "preview?speechAudio=true", actor);
    assert.equal(response.status, 200);
    return (await response.json()) as MediaPreviewResponseDto;
  }

  test("the stored proof and speech answer a member, sample by sample", async () => {
    const asset = await video();
    assert.equal(asset.pictureTiming?.originUs, PICTURE.originUs);
    const proxy = await derive(asset, "proxy"),
      asr = await derive(asset, "asr");
    objects.signed.length = objects.read.length = 0;
    const answer = await preview(asset, VIEWER);
    assert.deepEqual(answer.speechAudio, { available: true, picture: PICTURE });
    assert.deepEqual(objects.signed, [proxy], "no link to the speech is made");
    assert.doesNotMatch(JSON.stringify(answer), /extracted-audio|asr\.wav/);
    for (const [startUs, endUs, first, end] of [
      ["0", "4000000", 0, 64_000],
      ["1033367", "2002001", 16_534, 32_033],
      ["3999937", "4000000", 63_999, 64_000],
    ] as const) {
      const response = await get(asset, range(startUs, endUs), VIEWER);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const wav = Buffer.from(await response.arrayBuffer());
      assert.equal(wav.length, 44 + 2 * (end - first));
      for (let i = first; i < end; i++)
        if (wav.readInt16LE(44 + 2 * (i - first)) !== i % 32_000)
          assert.fail(`sample ${i} of ${startUs}-${endUs}`);
    }
    assert.deepEqual([...new Set(objects.read)], [asr]);
  });

  test("a missing, stale or swapped record proves nothing", async () => {
    const other = "ab".repeat(32);
    for (const [name, evidence] of [
      ["from before the proof was recorded", null],
      ["about other bytes", { sourceSha256: other }],
      ["about other presets", { derivation: "us128-v2" }],
      ["of an unknown version", { version: 2 }],
      ["with an end before its start", { originUs: "3900000", endUs: "500000" }],
    ] as const) {
      const asset = await video(PROJECT, evidence);
      await derive(asset, "proxy");
      await derive(asset, "asr");
      assert.deepEqual(
        (await preview(asset)).speechAudio,
        { available: true, picture: null },
        name,
      );
    }
    // The proof is right, and one of the files is not the one that it is about.
    for (const [name, proxy, asr, available] of [
      ["the proxy of other bytes", { sourceSha256: other }, {}, true],
      ["the proxy of other presets", { version: "us128-v0" }, {}, true],
      ["the speech of other bytes", {}, { sourceSha256: other }, false],
      ["the speech of other presets", {}, { version: "us128-v0" }, false],
      ["the speech of another length", {}, { sourceDurationUs: "3999999" }, false],
    ] as const) {
      const asset = await video();
      await derive(asset, "proxy", { parameters: proxy });
      await derive(asset, "asr", { parameters: asr });
      objects.read.length = 0;
      assert.deepEqual((await preview(asset)).speechAudio, { available, picture: null }, name);
      if (available) continue;
      assert.equal((await get(asset, range("0", "1000000"))).status, 404, name);
      assert.deepEqual(objects.read, [], `${name} is not looked up in the storage`);
    }
  });

  test("a row without its object is not available", async () => {
    const asset = await video();
    await derive(asset, "proxy");
    const key = await derive(asset, "asr", { body: null });
    assert.equal((await preview(asset)).speechAudio?.available, false);
    const response = await get(asset, range("0", "1000000"));
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /extracted-audio|projects\//);
    // An object that is not as long as its row says.
    await objects.put(key, Buffer.from("short"), "audio/wav", sha256("short"));
    stored.push(key);
    assert.equal((await preview(asset)).speechAudio?.available, false);
    assert.notEqual((await get(asset, range("0", "1000000"))).status, 200);
  });

  test("nobody else causes a signature or a read", async () => {
    const mine = await video(),
      theirs = await video(OTHER);
    for (const asset of [mine, theirs]) {
      await derive(asset, "proxy");
      await derive(asset, "asr");
    }
    objects.signed.length = objects.read.length = 0;
    for (const resource of ["preview?speechAudio=true", range("0", "1000000")]) {
      assert.equal((await get(mine, resource, null)).status, 401);
      assert.equal((await get(mine, resource, STRANGER)).status, 404);
      assert.equal((await get(theirs, resource, OWNER)).status, 404);
      // An asset under the Project of the caller, and the other way round.
      assert.equal((await get(theirs, resource, OWNER, PROJECT)).status, 404);
      assert.equal((await get(mine, resource, STRANGER, OTHER)).status, 404);
    }
    assert.deepEqual([objects.signed, objects.read], [[], []]);
  });

  test("the storage answers only a current signature, and renewal asks for the member again", async () => {
    const asset = await video();
    const keys = [await derive(asset, "proxy"), await derive(asset, "asr")];
    for (const key of keys) {
      const anonymous = await fetch(`${endpoint}/${bucket}/${key}`);
      assert.equal(anonymous.status, 403);
      await anonymous.body?.cancel();
    }
    const link = (await preview(asset, VIEWER)).proxy.url!;
    const read = async (url: string) => {
      const response = await fetch(url);
      await response.arrayBuffer();
      return response.status;
    };
    assert.equal(await read(link), 200);
    // The signature of the proxy opens nothing else.
    assert.equal(await read(link.replace(keys[0]!, keys[1]!)), 403);
    await new Promise((resolve) => setTimeout(resolve, (LINK_SECONDS + 1.5) * 1000));
    assert.equal(await read(link), 403);
    const renewed = (await preview(asset, VIEWER)).proxy.url!;
    assert.equal(await read(renewed), 200);

    const loaded = await projects.findById(PROJECT);
    assert.ok(loaded);
    await projects.save(loaded.project.revokeMembership(OWNER, VIEWER, NOW), loaded.revision);
    objects.signed.length = objects.read.length = 0;
    for (const resource of ["preview?speechAudio=true", range("0", "1000000")])
      assert.equal((await get(asset, resource, VIEWER)).status, 404);
    assert.deepEqual([objects.signed, objects.read], [[], []]);
  });

  /** Runs while no lookup of derivatives can go on in PostgreSQL. */
  async function blocked<T>(work: () => Promise<T>): Promise<T> {
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN; LOCK TABLE derived_assets IN ACCESS EXCLUSIVE MODE");
      return await work();
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  }
  /** Lookups that PostgreSQL is running now. */
  const running = async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
         AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE '%FROM derived_assets%'`,
    );
    return rows[0]!.n;
  };
  const until = async (name: string, holds: () => Promise<boolean> | boolean) => {
    for (let turn = 0; !(await holds()); turn++) {
      if (turn > 500) assert.fail(name);
      await delay(10);
    }
  };

  test("a lookup that is blocked in PostgreSQL holds no place of a caller who is gone", async () => {
    const asset = await video();
    await derive(asset, "asr");
    objects.read.length = 0;
    const slice = range("0", "1000000");
    await blocked(async () => {
      const leave = new AbortController();
      const ask = (signal?: AbortSignal) => get(asset, slice, OWNER, PROJECT, signal);
      const first = Array.from({ length: SPEECH_LIMITS.active }, () => ask(leave.signal));
      for (const each of first) each.catch(() => undefined);
      await until("the lookups block", async () => (await running()) === SPEECH_LIMITS.active);
      const refused = await ask();
      assert.deepEqual([refused.status, refused.headers.get("retry-after")], [429, "1"]);
      leave.abort();
      await Promise.allSettled(first);
      // The first lookups are still blocked, and the same user gets as far as they did.
      const again: Promise<Response>[] = [];
      await until("the places are back", async () => {
        const stop = new AbortController();
        const next = ask(stop.signal);
        const status = await Promise.race([next.then((r) => r.status), delay(150, "waits")]);
        if (status === "waits") again.push(next);
        return status === "waits";
      });
      assert.ok((await running()) > SPEECH_LIMITS.active);
      // Without a disconnect the statement limit ends it, as a failure of the database.
      assert.equal((await again[0]!).status, 503);
    });
    assert.deepEqual(objects.read, []);
    await until("all have ended", async () => (await running()) === 0);
    assert.equal((await get(asset, slice)).status, 200);
  });

  test("callers who come and go leave few lookups behind, and connections for the others", async () => {
    const asset = await video();
    await derive(asset, "asr");
    const reader = new PostgresDerivedAssetReader(lookups);
    const work: Promise<string>[] = [];
    await blocked(async () => {
      for (let n = 0; n < 40; n++) {
        const leave = new AbortController();
        work.push(
          reader
            .listByMediaAsset(asset.id, {
              signal: leave.signal,
              endsAt: performance.now() + 30_000,
            })
            .then(
              () => "found",
              (error: unknown) =>
                error instanceof DatabaseUnavailable ? "unavailable" : String(error),
            ),
        );
        await delay(5);
        leave.abort();
      }
      assert.ok((await running()) <= MAX_OPEN_LOOKUPS);
      assert.ok(lookups.totalCount - lookups.idleCount <= MAX_OPEN_LOOKUPS);
      const other = await lookups.query<{ one: number }>("SELECT 1 AS one");
      assert.equal(other.rows[0]!.one, 1, "another route still gets a connection");
      assert.deepEqual(new Set(await Promise.all(work)), new Set(["unavailable"]));
    });
    await until("all have ended", async () => (await running()) === 0);
    const open = { signal: new AbortController().signal, endsAt: performance.now() + 30_000 };
    assert.equal((await reader.listByMediaAsset(asset.id, open)).length, 1);
    assert.equal(lookups.waitingCount, 0);
  });

  test("a lookup takes no longer than its request may, and leaves no limit behind", async () => {
    const asset = await video();
    const reader = new PostgresDerivedAssetReader(lookups);
    const { signal } = new AbortController();
    const started = performance.now();
    await blocked(() =>
      assert.rejects(
        reader.listByMediaAsset(asset.id, { signal, endsAt: started + 300 }),
        DatabaseUnavailable,
      ),
    );
    const took = performance.now() - started;
    assert.ok(took > 200 && took < STATEMENT_MS / 2, `${took} ms`);
    const shown = await Promise.all(
      Array.from({ length: 5 }, () =>
        lookups.query<{ statement_timeout: string }>("SHOW statement_timeout"),
      ),
    );
    for (const { rows } of shown) assert.equal(rows[0]!.statement_timeout, "1500ms");
    // Its time is over already.
    await assert.rejects(
      reader.listByMediaAsset(asset.id, { signal, endsAt: performance.now() - 1 }),
      DatabaseUnavailable,
    );
  });

  test("a pool without a free connection is a failure of the database, not a used place", async () => {
    const asset = await video();
    await derive(asset, "asr");
    const slice = range("0", "1000000");
    const taken = await Promise.all(
      Array.from({ length: lookups.options.max ?? 10 }, () => lookups.connect()),
    );
    try {
      for (let turn = 0; turn < 2; turn++) {
        const started = performance.now();
        const answers = await Promise.all(
          Array.from({ length: SPEECH_LIMITS.active }, () => get(asset, slice)),
        );
        for (const { status } of answers) assert.equal(status, 503);
        assert.ok(performance.now() - started < 3 * CONNECT_MS);
      }
    } finally {
      for (const client of taken) client.release();
    }
    assert.equal((await get(asset, slice)).status, 200);
  });

  test("the log names no object and no signature", () => {
    assert.ok(lines.length > 0);
    assert.doesNotMatch(lines.join("\n"), /X-Amz|Signature|extracted-audio|\/derived\//);
  });
});
