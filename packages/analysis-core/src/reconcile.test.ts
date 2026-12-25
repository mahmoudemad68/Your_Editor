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

test("eight unusable requests are reported and do not hold up a ninth", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const assets = Array.from({ length: 9 }, (_, index) => `asset-${index}`);
  const answered: unknown[] = [];
  const pool = {
    query: async (_text: string, [limit, delayed]: [number, string[]]) => ({
      rows: assets
        .filter((id) => !answered.includes(id) && !delayed.includes(id))
        .slice(0, limit)
        .map((media_asset_id) => ({ media_asset_id })),
    }),
    connect: async () => ({
      query: async (text: string, [id]: unknown[] = []) => {
        if (text.includes("FOR UPDATE OF a")) {
          if (id !== "asset-8") throw new Error("private driver detail");
          answered.push(id);
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    }),
  };
  const store = new PostgresAnalysis(pool as unknown as Pool);
  const pass = async () => {
    const failed: string[] = [];
    const report = (id: string) => void failed.push(id);
    await store.reconcile(configuration, { ffmpegVersion: "7" }, undefined, report);
    return failed;
  };
  const broken = assets.slice(0, 8);
  assert.deepEqual(await pass(), broken);
  assert.deepEqual(answered, []);
  assert.deepEqual(await pass(), []);
  assert.deepEqual(answered, ["asset-8"]);
  // The requests stay recorded and are tried again later, reported once per attempt.
  t.mock.timers.tick(29_999);
  assert.deepEqual(await pass(), []);
  t.mock.timers.tick(1);
  assert.deepEqual(await pass(), broken);
});
