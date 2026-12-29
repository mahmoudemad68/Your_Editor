import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  Font,
  FontConflict,
  fontId,
  fontSelection,
  type FontSnapshot,
  instant,
  Project,
  projectId,
  userId,
} from "@editagent/domain";
import { Pool } from "pg";
import { applyMigrations } from "./migrate.js";
import { PostgresFontRepository } from "./postgres-font-repository.js";
import { PostgresProjectRepository } from "./postgres-project-repository.js";

const TEST_DATABASE = "editagent_us406";
const OWNER = userId("018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const OTHER = projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f");
const FONT = fontId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
const adminUrl =
  process.env["DATABASE_URL"] ??
  "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";

const snapshot: FontSnapshot = {
  id: FONT,
  projectId: PROJECT,
  displayFilename: "Cairo.ttf",
  sourceFormat: "ttf",
  sourceSha256: "ab".repeat(32),
  format: "ttf",
  contentSha256: "cd".repeat(32),
  byteSize: 1000,
  family: "Cairo",
  weights: [400, 700],
  styles: ["normal", "oblique"],
  scripts: ["Latn", "Arab"],
  variable: true,
  licenseDescription: null,
  licenseUrl: "https://openfontlicense.org/",
  tags: [],
  validator: "font-core-test",
  createdAt: instant(10n),
  updatedAt: instant(10n),
};

describe("font repository against PostgreSQL", { concurrency: 1 }, () => {
  let pool: Pool;
  let fonts: PostgresFontRepository;

  before(async () => {
    const admin = new Pool({ connectionString: adminUrl });
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
    await admin.end();
    const url = new URL(adminUrl);
    url.pathname = `/${TEST_DATABASE}`;
    pool = new Pool({ connectionString: url.toString() });
    await applyMigrations(pool);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, failed_login_count, created_at, updated_at)
       VALUES ($1, 'owner@example.test', $2, 0, 10, 10)`,
      [OWNER, "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"],
    );
    const projects = new PostgresProjectRepository(pool);
    for (const id of [PROJECT, OTHER])
      await projects.save(Project.create(id, "Launch", OWNER, instant(10n)), null);
    fonts = new PostgresFontRepository(pool);
  });

  after(async () => {
    await pool.end();
  });

  test("a font round-trips and is found only through its own Project", async () => {
    await fonts.save(Font.restore(snapshot));
    assert.deepEqual((await fonts.find(PROJECT, FONT))?.toSnapshot(), snapshot);
    assert.deepEqual(
      (await fonts.findBySource(PROJECT, snapshot.sourceSha256))?.toSnapshot(),
      snapshot,
    );
    assert.equal((await fonts.listByProject(PROJECT)).length, 1);
    assert.equal(await fonts.find(OTHER, FONT), null);
    assert.equal(await fonts.findBySource(OTHER, snapshot.sourceSha256), null);
    assert.deepEqual(await fonts.listByProject(OTHER), []);
  });

  test("one source is registered once per Project", async () => {
    const id = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";
    await assert.rejects(fonts.save(Font.restore({ ...snapshot, id })), FontConflict);
    await fonts.save(Font.restore({ ...snapshot, id, projectId: OTHER }));
    assert.equal((await fonts.listByProject(OTHER))[0]?.id, id);
  });

  test("only tags change, and only through the owning Project", async () => {
    const font = Font.restore(snapshot).withTags(["clean"], instant(20n));
    await fonts.saveTags(Font.restore({ ...font.toSnapshot(), projectId: OTHER }));
    assert.deepEqual((await fonts.find(PROJECT, FONT))?.tags, []);
    await fonts.saveTags(font);
    assert.deepEqual((await fonts.find(PROJECT, FONT))?.toSnapshot(), font.toSnapshot());
    for (const change of ["family = 'Other'", "scripts = ARRAY['Latn']", "validator = 'other'"])
      await assert.rejects(pool.query(`UPDATE fonts SET ${change} WHERE id = $1`, [FONT]), {
        code: "23514",
      });
  });

  test("a selection is replaced whole, and only for its own Project", async () => {
    assert.equal(await fonts.findSelection(PROJECT), null);
    const first = fontSelection([
      { fontId: FONT, roles: ["titles", "captions"] },
      { fontId: "inter", roles: [] },
    ]);
    await fonts.saveSelection(PROJECT, first, instant(20n));
    const byId = (a: { fontId: string }, b: { fontId: string }) => a.fontId.localeCompare(b.fontId);
    assert.deepEqual([...(await fonts.findSelection(PROJECT))!].sort(byId), [...first].sort(byId));
    assert.equal(await fonts.findSelection(OTHER), null);

    // The query that docs/contracts/font-registry.md gives to readers for the agent.
    const agentRows = async () =>
      (
        await pool.query<{ id: string }>(
          `SELECT f.id::text FROM fonts f
           LEFT JOIN project_font_selections s ON s.project_id = f.project_id
           WHERE f.project_id = $1 AND (s.project_id IS NULL OR s.fonts ? f.id::text)`,
          [PROJECT],
        )
      ).rows.map((row) => row.id);
    assert.deepEqual(await agentRows(), [FONT]);
    await fonts.saveSelection(PROJECT, [], instant(30n));
    assert.deepEqual(await fonts.findSelection(PROJECT), []);
    assert.deepEqual(await agentRows(), []);
  });

  test("the database refuses a font under another key", async () => {
    await assert.rejects(
      pool.query(
        `INSERT INTO fonts SELECT '018f6b6e-7c3a-7b2e-8d3e-9c0b1a2d3e4f', project_id,
           display_filename, source_format, repeat('e', 64), format, content_sha256, byte_size,
           'projects/' || project_id::text || '/fonts/quarantine/' || source_sha256, family, weights,
           styles, scripts, variable, license_description, license_url, tags, validator,
           created_at, updated_at FROM fonts WHERE id = $1`,
        [FONT],
      ),
      { code: "23514", constraint: "fonts_owned_key" },
    );
  });
});
