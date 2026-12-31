import type { SourceSnapshot } from "@editagent/domain";
import type { PoolClient } from "pg";
import { REVIEWED_TRUST_LEVELS, licenseAllowed, type LicenseRow } from "./asset-search.js";

/** The registry assets that one step brings into a timeline. */
export interface LibraryUse {
  readonly category: "music" | "broll";
  readonly sources: readonly SourceSnapshot[];
}

/** True when the project has the credit of every asset, for the bytes that the registry holds now, and
 * a run may still use each one. The authority checked them when the tool made its proposal, and a
 * takedown can come after that. So the transaction that saved the timeline asks here before it
 * commits. A takedown that is not committed yet is waited for, and a later one waits for this
 * transaction. */
export async function creditsLibraryUse(
  db: Pick<PoolClient, "query">,
  project: string,
  { category, sources }: LibraryUse,
): Promise<boolean> {
  const { rows } = await db.query<LicenseRow & { id: string; duration_us: string | null }>(
    `SELECT a.id::text, a.duration_us::text, a.license_kind, a.license_id, a.license_url, a.attribution
     FROM assets a JOIN project_asset_credits c
       ON c.asset_id = a.id AND c.content_sha256 = a.content_sha256
     WHERE c.project_id = $1 AND a.id = ANY ($2::uuid[]) AND a.category = $3
       AND a.trust_level = ANY ($4::text[])
     ORDER BY a.id FOR SHARE OF a`,
    [project, sources.map(({ id }) => id), category, REVIEWED_TRUST_LEVELS],
  );
  // The render refuses a source whose length is not the registered one.
  return sources.every(({ id, durationUs }) =>
    rows.some((row) => row.id === id && row.duration_us === durationUs && licenseAllowed(row)),
  );
}
