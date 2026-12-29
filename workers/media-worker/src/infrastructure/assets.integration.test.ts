import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  Asset,
  AssetConflict,
  assetId,
  type AssetQuery,
  type AssetSnapshot,
  createUuidV7,
  instant,
  LocalAssetProvider,
  matchesAssetQuery,
  SPDX_LICENSE_IDS,
} from "@editagent/domain";
import { Pool, type PoolClient } from "pg";
import { PostgresAssetFrames } from "./postgres-asset-frames.js";
import { PostgresAssetRepository } from "./postgres-asset-repository.js";

const migrations = path.resolve(__dirname, "../../../../apps/api/migrations");
const adminUrl =
  process.env["DATABASE_URL"] ??
  "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
const newId = () => createUuidV7(Date.now(), randomBytes(10));

const music = (change: Partial<AssetSnapshot> = {}): Asset =>
  Asset.restore({
    id: newId(),
    category: "music",
    name: "Bed",
    description: "A calm bed",
    tags: ["loop", "calm"],
    music: { bpm: 90, moods: ["calm", "warm"] },
    license: { kind: "spdx", id: "CC0-1.0", url: null, attribution: null },
    source: { name: "project-generated", url: null },
    trustLevel: "first_party",
    contentSha256: randomBytes(32).toString("hex"),
    byteSize: 1234,
    technical: {
      mimeType: "audio/mp4",
      durationUs: 24_000_001n,
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: "aac",
      sampleRate: 48_000,
      audioChannels: 2,
    },
    validator: "media-test",
    createdAt: instant(1n),
    ...change,
  });
const clip = (change: Partial<AssetSnapshot> = {}): Asset =>
  music({
    category: "broll",
    music: null,
    tags: ["loop", "blue"],
    license: { kind: "spdx", id: "CC-BY-4.0", url: null, attribution: "Clip by B" },
    source: { name: "stock", url: "https://stock.example/clip" },
    trustLevel: "curated",
    technical: {
      mimeType: "video/mp4",
      durationUs: 4_000_000n,
      width: 1280,
      height: 720,
      videoCodec: "h264",
      audioCodec: null,
      sampleRate: null,
      audioChannels: null,
    },
    createdAt: instant(2n),
    ...change,
  });

async function emptyDatabase(t: TestContext, name: string): Promise<Pool> {
  const database = `editagent_${name}_${process.pid}`;
  const admin = new Pool({ connectionString: adminUrl });
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  const pool = new Pool({ connectionString: url.toString() });
  const open = new Set<PoolClient>();
  pool.on("connect", (client) => open.add(client));
  pool.on("remove", (client) => open.delete(client));
  t.after(async () => {
    await pool.end();
    // A refused statement makes the pool discard its connection, and end() does not wait for that
    // connection to close. FORCE would terminate it, and the pool would throw the error.
    while (open.size > 0) await once(pool, "remove");
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });
  return pool;
}

async function migrate(pool: Pool, wanted: (name: string) => boolean): Promise<void> {
  const names = (await readdir(migrations)).filter((n) => n.endsWith(".sql")).sort();
  for (const name of names.filter(wanted))
    await pool.query(await readFile(path.join(migrations, name), "utf8"));
}

test("US-411 the assets table", { timeout: 120_000 }, async (t) => {
  const pool = await emptyDatabase(t, "us411");
  await migrate(pool, () => true);
  const assets = new PostgresAssetRepository(pool);
  const bed = music();
  const stock = clip();
  const named = clip({
    license: {
      kind: "named",
      id: "Example Stock License",
      url: "https://stock.example/license",
      attribution: "Clip by C",
    },
    trustLevel: "untrusted",
    createdAt: instant(3n),
  });

  await t.test("stores and restores every field", async () => {
    for (const asset of [bed, stock, named]) {
      await assets.save(asset);
      assert.deepEqual(await assets.find(asset.id), asset);
      assert.deepEqual(await assets.findByContent(asset.contentSha256), asset);
    }
    assert.equal(await assets.find(assetId(newId())), null);
  });

  await t.test("keeps one asset for the same bytes under concurrent imports", async () => {
    const contentSha256 = randomBytes(32).toString("hex");
    const saves = await Promise.allSettled(
      Array.from({ length: 8 }, () => assets.save(music({ contentSha256, tags: ["race"] }))),
    );
    assert.equal(saves.filter(({ status }) => status === "fulfilled").length, 1);
    for (const save of saves)
      if (save.status === "rejected") assert.ok(save.reason instanceof AssetConflict);
    assert.equal((await assets.search({ tags: ["race"] })).length, 1);
    await pool.query("DELETE FROM assets WHERE content_sha256 = $1", [contentSha256]);
  });

  await t.test("filters as the domain does, by license first of all", async () => {
    const all = [bed, stock, named];
    const queries: AssetQuery[] = [
      {},
      { category: "music" },
      { category: "icon" },
      { tags: ["loop"] },
      { tags: ["loop", "blue"] },
      { licenseIds: ["CC0-1.0"] },
      { licenseIds: ["CC-BY-4.0", "MIT"] },
      { licenseIds: [] },
      // Only SPDX licenses have an id to search by.
      { licenseIds: ["Example Stock License"] },
      { attributionFree: true },
      { attributionFree: false },
      { trustLevels: ["first_party", "curated"] },
      { trustLevels: [] },
      { category: "broll", licenseIds: ["CC-BY-4.0"], trustLevels: ["curated"] },
      { tags: ["' OR 1=1 --"] },
    ];
    for (const query of queries)
      assert.deepEqual(
        (await assets.search(query)).map(({ id }) => id),
        all.filter((asset) => matchesAssetQuery(asset.details, query)).map(({ id }) => id),
        JSON.stringify(query),
      );
    assert.deepEqual(await assets.search({ limit: 1 }), [bed]);
    const provider = new LocalAssetProvider(assets);
    const [candidate] = await provider.search({ attributionFree: true });
    assert.equal((await provider.fetch(candidate!)).storageKey, bed.storageKey);
  });

  await t.test("the database refuses what the domain refuses", async () => {
    const columns = (
      await pool.query<{ name: string }>(
        `SELECT column_name AS name FROM information_schema.columns
         WHERE table_name = 'assets' ORDER BY ordinal_position`,
      )
    ).rows.map(({ name }) => name);
    const key = (sha: string) => `assets/sha256/${sha}.mp4`;
    /** Copies the stock clip as a new row, with some columns replaced. */
    const insert = async (change: Record<string, unknown>) => {
      const sha = randomBytes(32).toString("hex");
      const values: Record<string, unknown> = {
        id: newId(),
        content_sha256: sha,
        storage_key: key(sha),
        ...change,
      };
      const names = Object.keys(values);
      const from = columns.map((c) => (names.includes(c) ? `$${names.indexOf(c) + 2}` : c));
      await pool.query(
        `INSERT INTO assets (${columns.join(", ")}) SELECT ${from.join(", ")} FROM assets WHERE id = $1`,
        [stock.id, ...Object.values(values)],
      );
    };
    const refused = (change: Record<string, unknown>, code: string) =>
      assert.rejects(
        insert(change),
        (error: unknown) => (error as { code?: string }).code === code,
        JSON.stringify(change),
      );
    await insert({ name: "control" });
    const terms = { license_kind: "named", license_url: "https://a.example/x" };
    await insert({ ...terms, license_id: "Jamendo SA License" });
    await insert({ ...terms, license_id: "Canon Commercial License", attribution: "موسيقى" });
    for (const license_id of [
      ...SPDX_LICENSE_IDS,
      "CC-BY-NC-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-NC-ND-4.0",
      "cc by nc",
      "CCBYNC4.0",
      "BY-SA",
      "Creative Commons Attribution-NonCommercial 4.0",
      "Attribution-NoDerivatives",
      "Share-Alike",
      "GPL-3.0-only",
      "Editorial use only",
      "CCBYNCLicense",
      "CC-BY-NClicense",
      "Attribution-NonCommerical",
      "Shutterstock Editorial License",
      "Research use only",
      "Non-profit use only",
      "Personal license",
      "LAL-1.3",
      "ODbL-1.0",
      "CDLA-Sharing-1.0",
      "MPL-2.0",
      "cc0",
      "unknown",
      "Unknown license",
      "N.A.",
      "not specified",
      "-",
      "?",
      "СС-BY-NC-4.0",
    ])
      await refused({ ...terms, license_id }, "23514");
    await insert({ license_url: "https://creativecommons.org/licenses/by/4.0/" });
    for (const license_url of [
      "https://creativecommons.org/licenses/by-nc/4.0/",
      "https://www.CreativeCommons.org:443//Licenses/by-nc-sa/4.0/",
      "https://creativecommons.org/licenses/nd/1.0",
      "https://www.gnu.org/licenses/gpl-3.0.html",
    ]) {
      await refused({ license_url }, "23514");
      await refused({ ...terms, license_id: "Example License", license_url }, "23514");
    }
    for (const attribution of ["", " ", " A", "-", "2024", "\t"])
      await refused({ attribution }, "23514");
    for (const column of ["license_kind", "license_id", "source_name", "trust_level"])
      await refused({ [column]: null }, "23502");
    for (const change of [
      { license_id: "" },
      { license_id: "CC-BY-NC-4.0" },
      { license_id: "NOASSERTION" },
      { license_kind: "named", license_id: "Stock License" },
      { attribution: null },
      { source_name: "" },
      { source_name: "project-generated" },
      { trust_level: "first_party" },
      { trust_level: "verified" },
      { category: "template" },
      { category: "icon" },
      { category: "music" },
      { bpm: 90 },
      { mime_type: "text/html" },
      { storage_key: "assets/sha256/../../projects/x" },
      { content_sha256: "x" },
      { byte_size: 0 },
      { duration_us: 0 },
      { id: "018f6b6e-7c3a-4b2c-8d3e-9c0b1a2d3e4f" },
    ])
      await refused(change, "23514");
    await refused(
      { content_sha256: stock.contentSha256, storage_key: key(stock.contentSha256) },
      "23505",
    );
  });

  await t.test("US-412 keeps the first frame of an asset and refuses other sizes", async () => {
    const frames = new PostgresAssetFrames(pool);
    const pixels = randomBytes(224 * 224 * 3);
    assert.equal(await frames.has(stock.id), false);
    await assert.rejects(frames.save(stock.id, pixels.subarray(1)), /asset_frames_pixels_check/);
    await frames.save(stock.id, pixels);
    await frames.save(stock.id, randomBytes(pixels.length));
    assert.equal(await frames.has(stock.id), true);
    const { rows } = await pool.query<{ pixels: Buffer }>("SELECT pixels FROM asset_frames");
    assert.deepEqual(rows, [{ pixels }]);
  });

  await t.test("a registered asset is immutable", async () => {
    for (const set of ["license_id = 'CC0-1.0'", "attribution = 'Someone else'"])
      await assert.rejects(
        pool.query(`UPDATE assets SET ${set} WHERE id = $1`, [stock.id]),
        /immutable/,
      );
  });
});

test("FU-209R1 a row from before 0039 stays readable", { timeout: 120_000 }, async (t) => {
  const pool = await emptyDatabase(t, "fu209r1");
  await migrate(pool, (name) => name < "0039");
  const assets = new PostgresAssetRepository(pool);
  const old = clip({
    license: {
      kind: "named",
      id: "Shutterstock Editorial License",
      url: "https://creativecommons.org/licenses/by-nc/4.0/",
      attribution: "Clip by D",
    },
  });
  await assets.save(old);
  await migrate(pool, (name) => name >= "0039");
  const bed = music({ createdAt: instant(3n) });
  await assets.save(bed);
  assert.deepEqual(await assets.search({}), [old, bed]);
  assert.deepEqual(await assets.search({ category: "broll" }), [old]);
  assert.deepEqual(await assets.find(old.id), old);
  assert.deepEqual(await assets.findByContent(old.contentSha256), old);
  // The new rules hold for new rows, and the documented review finds the old one.
  const again = clip({ license: old.details.license });
  await assert.rejects(
    assets.save(again),
    (error: unknown) => (error as { code?: string }).code === "23514",
  );
  const validate = "ALTER TABLE assets VALIDATE CONSTRAINT assets_license";
  await assert.rejects(pool.query(validate), /violated by some row/);
  await pool.query("DELETE FROM assets WHERE id = $1", [old.id]);
  await pool.query(validate);
});
