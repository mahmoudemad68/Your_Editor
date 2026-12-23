/**
 * Issue #82: API requests during a real PostgreSQL outage, with default limits.
 * The container belongs to this test. The shared development services stay up.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { startPostgres } from "./support/containers.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "apps/api/package.json"));
const { instant, mediaAssetId, projectId, userId } = require("@editagent/domain");
const { parseApiConfig } = require("@editagent/shared");
const { createDatabasePool, migrateDatabase } = require("./dist/infrastructure/database-pool.js");
const { DatabaseUnavailable } = require("./dist/application/database-unavailable.js");
const { createApiApplication } = require("./dist/create-api-application.js");
const { bindActor } = require("./dist/presentation/actor.js");
const {
  InMemoryMediaAssetRepository,
} = require("./dist/application/in-memory-media-repository.js");
const { MemoryObjectStorage } = require("./dist/application/memory-object-storage.js");
const {
  PostgresProjectRepository,
} = require("./dist/infrastructure/postgres-project-repository.js");
const {
  PostgresUploadSessionRepository,
} = require("./dist/infrastructure/postgres-upload-sessions.js");

const ACTOR = userId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f");
const MEDIA = mediaAssetId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
const execute = promisify(execFile);
const docker = (...args) => execute("docker", args, { timeout: 30_000 });

test(
  "API requests fail fast with 503 while PostgreSQL is paused, then recover",
  { timeout: 180_000 },
  async () => {
    const postgres = await startPostgres();
    const id = postgres.container.getId();
    let pool, app;
    let paused = false;
    try {
      const config = parseApiConfig({
        DATABASE_URL: postgres.url,
        REDIS_URL: "redis://127.0.0.1:6379/0",
        S3_ENDPOINT: "http://127.0.0.1:9000",
        S3_PUBLIC_ENDPOINT: "http://127.0.0.1:9000",
        S3_BUCKET: "unused",
        S3_ACCESS_KEY_ID: "unused",
        S3_SECRET_ACCESS_KEY: "unused",
        S3_REGION: "us-east-1",
        AUTH_JWT_SECRET: "local-development-jwt-secret-32chars",
      });
      await migrateDatabase(config);
      pool = createDatabasePool(config);
      await pool.query(
        "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,'outage@example.test','$argon2id$fixture',0,0)",
        [ACTOR],
      );
      app = await createApiApplication(
        {
          projects: new PostgresProjectRepository(pool),
          media: new InMemoryMediaAssetRepository(),
          objects: new MemoryObjectStorage(),
          clock: { now: () => instant(0n) },
          ids: { next: () => PROJECT },
          mediaIds: { next: () => MEDIA },
          presignTtlSeconds: 900,
        },
        (use) =>
          use((request, _response, next) => {
            bindActor(request, ACTOR);
            next();
          }),
      );
      await app.listen(0, "127.0.0.1");
      const url = `http://127.0.0.1:${app.getHttpServer().address().port}/projects`;
      const refused = async () => {
        const started = performance.now();
        const response = await fetch(url);
        const elapsed = performance.now() - started;
        const body = await response.text();
        assert.equal(response.status, 503, body);
        assert.equal(JSON.parse(body).title, "Service Unavailable");
        assert.doesNotMatch(body, /postgres|timeout|ECONN|terminated|test_user/i);
        assert.ok(elapsed < 6_500, `503 took ${Math.round(elapsed)}ms`);
      };
      const recovered = async () => {
        const deadline = performance.now() + 30_000;
        let status = 0;
        while (performance.now() < deadline) {
          const response = await fetch(url);
          await response.arrayBuffer();
          status = response.status;
          if (status === 200) return;
          await delay(200);
        }
        assert.equal(status, 200);
      };
      assert.equal((await fetch(url)).status, 200);

      // PostgreSQL itself cancels a slow statement, and the connection survives.
      const client = await pool.connect();
      const pid = "SELECT pg_backend_pid() AS pid";
      const before = (await client.query(pid)).rows[0].pid;
      await assert.rejects(
        () => client.query("SELECT pg_sleep(30)"),
        (error) => error instanceof DatabaseUnavailable && error.cause.code === "57014",
      );
      assert.equal((await client.query(pid)).rows[0].pid, before);

      // An upload lock can be held for longer than one statement may run.
      const upload = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";
      await client.query("SELECT pg_advisory_lock(hashtextextended($1,123))", [upload]);
      const waiting = new PostgresUploadSessionRepository(pool).withSession(
        upload,
        async (session) => session,
      );
      await delay(config.databaseStatementTimeoutMs + 1_500);
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1,123))", [upload]);
      assert.equal(await waiting, null);

      // The interrupted write is neither committed nor inherited by a later request.
      await client.query("BEGIN");
      await client.query("UPDATE users SET email='interrupted@example.test' WHERE id=$1", [ACTOR]);
      await docker("pause", id);
      paused = true;
      await Promise.all([
        assert.rejects(() => client.query("SELECT 1"), DatabaseUnavailable),
        ...Array.from({ length: 20 }, refused),
      ]);
      await assert.rejects(() => client.query("ROLLBACK"), DatabaseUnavailable);
      client.release();
      await refused();
      await docker("unpause", id);
      paused = false;
      await recovered();
      const user = await pool.query("SELECT email FROM users WHERE id=$1", [ACTOR]);
      assert.equal(user.rows[0].email, "outage@example.test");

      // Losing a checked-out, idle connection must not end the API process.
      const lost = await pool.connect();
      await lost.query("BEGIN");
      const lostPid = (await lost.query(pid)).rows[0].pid;
      const ended = new Promise((resolve) => lost.once("end", resolve));
      await pool.query("SELECT pg_terminate_backend($1)", [lostPid]);
      await ended;
      await assert.rejects(() => lost.query("SELECT 1"), DatabaseUnavailable);
      lost.release();
      await recovered();
    } finally {
      if (paused) await docker("unpause", id).catch(() => undefined);
      await app?.close();
      await pool?.end();
      await postgres.close();
    }
  },
);
