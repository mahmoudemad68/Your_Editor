/** Which stored tasks a reanalysis request reruns. PostgreSQL behaviour is covered by tests/integration. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Pool } from "pg";
import { analysisConfiguration } from "./configuration.js";
import { ANALYSIS_FAILURES, type AnalysisFailureCategory } from "./failures.js";
import { analyzerIdentity, inputVariant } from "./identity.js";
import { PostgresAnalysis } from "./infrastructure/postgres-analysis.js";
import { type Analyzer } from "./contracts.js";

const configuration = analysisConfiguration({});
const ANALYZERS: readonly Analyzer[] = ["transcript", "audio", "speech"];
const ASSET = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const SHA = "a".repeat(64);
const absent = { status: "not_available" };
const document = {
  schemaVersion: "1.2.0",
  mediaAssetId: ASSET,
  source: { sha256: SHA, durationUs: "8000000" },
  provenance: { producer: "media-analysis", producerVersion: "us210-v1" },
  sections: {
    metadata: absent,
    transcript: absent,
    audio: absent,
    scenes: absent,
    faces: absent,
    objects: absent,
  },
};
const inputs = ["asr", "mix"].map((variant) => ({
  artifactId: `artifact-${variant}`,
  variant,
  inputSha256: "b".repeat(64),
  projectId: "project",
  sourceSha256: SHA,
  durationUs: "8000000",
}));
type Ending = {
  status: "Failed" | "Cancelled";
  failure_category: AnalysisFailureCategory | null;
  failure_reason?: string;
};

/** Answers the statements of one reconcile pass and records what it schedules. */
function database(ending: Ending) {
  const scheduled: unknown[] = [];
  const query = async (text: string, values: unknown[] = []) => {
    let rows: unknown[] = [];
    if (/^SELECT a\.media_asset_id FROM media_analyses/.test(text))
      rows = [{ media_asset_id: ASSET }];
    else if (text.includes("FOR UPDATE OF a"))
      rows = [{ project_id: "project", actor: "owner", document, has_audio: true }];
    else if (text.includes("FOR SHARE OF m,p")) rows = [{ user_id: "owner" }];
    else if (text.includes("DISTINCT ON (d.metadata")) rows = inputs;
    else if (text.includes("DISTINCT ON(t.analyzer)"))
      rows = ANALYZERS.map((analyzer) => ({
        analyzer,
        generation: "1",
        identity_sha256: analyzerIdentity(
          analyzer,
          configuration,
          inputs.find((input) => input.variant === inputVariant(analyzer))!,
        ),
        result: null,
        ...ending,
      }));
    else if (text.includes("INSERT INTO analysis_tasks")) scheduled.push([values[2], values[4]]);
    return { rows, rowCount: rows.length };
  };
  const pool = { query, connect: async () => ({ query, release: () => undefined }) };
  return { pool: pool as unknown as Pool, scheduled };
}
async function rerun(ending: Ending) {
  const { pool, scheduled } = database(ending);
  const count = await new PostgresAnalysis(pool).reconcile(configuration, { ffmpegVersion: "7" });
  assert.equal(count, scheduled.length);
  return scheduled;
}
const ALL = ANALYZERS.map((analyzer) => [analyzer, 2]);

test("only a failure the identity determines is still current", async () => {
  for (const failure_category of Object.keys(ANALYSIS_FAILURES) as AnalysisFailureCategory[])
    assert.deepEqual(
      await rerun({ status: "Failed", failure_category }),
      ["invalid_input", "untrustworthy_alignment"].includes(failure_category) ? [] : ALL,
      failure_category,
    );
  assert.deepEqual(await rerun({ status: "Failed", failure_category: null }), ALL);
});

test("a cancelled or expired task does not inherit an earlier attempt's failure", async () => {
  const failure_category = "invalid_input";
  assert.deepEqual(await rerun({ status: "Cancelled", failure_category }), ALL);
  assert.deepEqual(
    await rerun({ status: "Failed", failure_category, failure_reason: "timed out" }),
    ALL,
  );
});
