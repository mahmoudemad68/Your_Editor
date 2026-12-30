import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Pool } from "pg";

const migrations = path.resolve(__dirname, "../../../../apps/api/migrations");

/**
 * Applies every migration to an empty test database, in the order of the API. The job
 * repository writes columns that later migrations add, so 0005_jobs.sql alone is not enough.
 */
export async function applyMigrations(pool: Pool): Promise<void> {
  const files = (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    await pool.query(await readFile(path.join(migrations, file), "utf8"));
  }
}
