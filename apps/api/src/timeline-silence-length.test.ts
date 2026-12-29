/** Long analyses through the real routes, use case and adapter. Only the SQL connection is a stub;
 * locking and the real tables are in timeline-silence.integration.test. */
import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { Project, instant, projectId, userId } from "@editagent/domain";
import { parseMediaAnalysis } from "@editagent/schemas";
import { ToolError, analysisDocumentHash, contentHash } from "@editagent/tool-sdk";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { TimelineSilence } from "./application/timeline-silence.js";
import { createApiApplication } from "./create-api-application.js";
import {
  ASSET,
  CLIP,
  SOURCE_SHA,
  fixtureId,
  longSilenceDocument,
  silenceTimeline,
} from "./fixtures/silence-timeline.js";
import { analysisRow } from "./fixtures/stored-analysis.js";
import { bindActor } from "./presentation/actor.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { PostgresSilenceEdits } from "./infrastructure/postgres-silence-edits.js";
import { PostgresTimelineStore } from "./infrastructure/postgres-timeline-store.js";

const LIMIT = 1_048_576,
  OWNER = userId(fixtureId(50)),
  PROJECT = projectId(fixtureId(2)),
  ROUTE = `/projects/${PROJECT}/timelines/${fixtureId(1)}/silence-removals`;
const size = (document: unknown) => Buffer.byteLength(JSON.stringify(document));
const tooLarge = (error: unknown) => error instanceof ToolError && error.code === "invalid_json";

type Proposal = Awaited<ReturnType<TimelineSilence["propose"]>>;
type Answer = Partial<Awaited<ReturnType<TimelineSilence["apply"]>>> & { code?: string };

/** One timeline, one analysis and the receipts, behind the statements that the adapters send. */
function database(initial: unknown, seconds: number) {
  const { timeline, stateSha256 } = silenceTimeline((s) => {
      s.sources[0]!.durationUs =
        s.composition.durationUs =
        s.tracks[0]!.clips[0]!.outPoint =
          String(seconds * 1_000_000);
    }),
    state = {
      analysis: analysisRow(initial),
      member: true,
      row: { snapshot: timeline.toSnapshot() as unknown, state_sha256: stateSha256 },
      receipts: 0,
    };
  const query = async (sql: string, values: unknown[] = []) => {
    const rows = (...found: unknown[]) => ({ rows: found, rowCount: found.length });
    if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/.test(sql)) return rows();
    if (sql.includes("FROM media_analyses"))
      return rows({ ...state.analysis, source_sha256: SOURCE_SHA });
    if (sql.includes("FOR UPDATE OF t")) return state.member ? rows(state.row) : rows();
    if (sql.includes("FROM editing_timelines")) return rows(state.row);
    if (sql.startsWith("SELECT * FROM editing_silence_commands")) return rows();
    if (sql.startsWith("UPDATE editing_timelines")) {
      state.row = { snapshot: JSON.parse(values[2] as string), state_sha256: values[3] as string };
      return rows(state.row);
    }
    if (sql.startsWith("INSERT INTO editing_silence_commands"))
      return rows({ receipts: ++state.receipts });
    throw new Error("Unexpected statement: " + sql);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  return { state, pool };
}

async function serve(initial: unknown, seconds: number) {
  const { state, pool } = database(initial, seconds),
    projects = new InMemoryProjectRepository(),
    now = () => instant(1000n);
  await projects.save(Project.create(PROJECT, "Demo", OWNER, now()), null);
  let ids = 200;
  const app = await createApiApplication(
    {
      timelineSilence: new TimelineSilence(
        projects,
        new PostgresTimelineStore(pool),
        new PostgresSilenceEdits(pool),
        () => fixtureId(ids++),
      ),
      projects,
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      clock: { now },
      ids: new NodeProjectIdGenerator(),
      mediaIds: new NodeMediaAssetIdGenerator(),
      presignTtlSeconds: 60,
    },
    (use) =>
      use((request, _response, next) => {
        bindActor(request, OWNER);
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  const answer = async <T>(response: Response) => ({
    status: response.status,
    body: (await response.json()) as T,
  });
  return {
    state,
    propose: async () => answer<Proposal>(await fetch(`${base}${ROUTE}/proposal?clipId=${CLIP}`)),
    post: async (path: string, body: object) =>
      answer<Answer>(
        await fetch(base + ROUTE + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      ),
    close: () => app.close(),
  };
}
const confirmation = (proposal: Proposal, confirmedIds: string[]) => ({
  requestId: fixtureId(90),
  stateSha256: proposal.stateSha256,
  analysisSha256: proposal.analysisSha256,
  clipId: proposal.clipId,
  paddingUs: proposal.paddingUs,
  confirmedIds,
});

test("a 30 minute analysis is proposed, pinned and confirmed", async () => {
  const seconds = 1800,
    document = longSilenceDocument(ASSET, seconds),
    api = await serve(document, seconds);
  // Without this the test would not cover the limit that it is about.
  assert.ok(size(document) > 2 * LIMIT);
  assert.throws(() => contentHash(document), tooLarge);
  try {
    const { status, body: proposal } = await api.propose();
    assert.equal(status, 200);
    assert.equal(proposal.cuts.length, 100);
    assert.equal(proposal.remaining, 350);
    assert.deepEqual((await api.propose()).body, proposal);
    const ids = proposal.cuts.map((c) => c.id),
      body = confirmation(proposal, ids);

    for (const change of [{ confirmedIds: ["f".repeat(64)] }, { paddingUs: "150000" }])
      assert.equal((await api.post("", { ...body, ...change })).status, 400);
    const stale = async (change: object = {}) => {
      const refused = await api.post("", { ...body, ...change });
      assert.deepEqual([refused.status, refused.body.code], [409, "stale_proposal"]);
    };
    await stale({ analysisSha256: "e".repeat(64) });
    await stale({ stateSha256: "e".repeat(64) });
    // Only the last measurement of the document differs, far beyond the first MiB.
    const changed = structuredClone(document),
      { audio } = changed.sections;
    assert.ok(audio.status === "completed");
    audio.data.waveformPeaks!.at(-1)!.maximum += 0.01;
    api.state.analysis = analysisRow(changed);
    await stale();
    // The same change of the stored bytes alone, with the recorded hashes of the reviewed document.
    api.state.analysis = { ...analysisRow(document), document: JSON.stringify(changed) };
    await stale();
    assert.notEqual((await api.propose()).body.analysisSha256, proposal.analysisSha256);
    // An analysis from before migration 0033 has the same pin.
    api.state.analysis = {
      ...analysisRow(document),
      document_sha256: null,
      document_text_sha256: null,
    };
    assert.deepEqual((await api.propose()).body, proposal);
    api.state.analysis = analysisRow(document);
    // The membership ended between the access check and the lock.
    api.state.member = false;
    await stale();
    const undo = await api.post(`/${fixtureId(91)}/undo`, { stateSha256: proposal.stateSha256 });
    assert.deepEqual([undo.status, undo.body.code], [409, "not_undoable"]);
    api.state.member = true;
    assert.equal(api.state.receipts, 0);

    const applied = await api.post("", body);
    assert.equal(applied.status, 200);
    assert.equal(applied.body.cutCount, 100);
    assert.equal(api.state.receipts, 1);
    assert.equal(api.state.row.state_sha256, applied.body.stateSha256);
  } finally {
    await api.close();
  }
});

test("an analysis is pinned the same way on both sides of 1 MiB", async () => {
  // A length close to the limit; segment text then fills the document to an exact size.
  const seconds = 580,
    sized = (bytes: number) => {
      const document = structuredClone(longSilenceDocument(ASSET, seconds)),
        { transcript } = document.sections;
      assert.ok(transcript.status === "completed");
      let missing = bytes - size(document);
      assert.ok(missing >= 0, `The fixture is ${-missing} bytes too large.`);
      for (const segment of transcript.data.segments) {
        const added = Math.min(missing, 16_000);
        segment.text += "a".repeat(added);
        missing -= added;
      }
      assert.equal(size(document), bytes);
      return parseMediaAnalysis(document);
    },
    below = sized(LIMIT - 1),
    at = sized(LIMIT),
    above = sized(LIMIT + 1);
  // Up to the limit the pin is the hash that every other feature uses for the same document.
  for (const document of [below, at])
    assert.equal(analysisDocumentHash(document), contentHash(document));
  assert.throws(() => contentHash(above), tooLarge);
  assert.equal(new Set([below, at, above].map(analysisDocumentHash)).size, 3);
  // Key order is not content: PostgreSQL returns jsonb keys in its own order.
  const reordered = Object.fromEntries(Object.entries(above).reverse());
  assert.equal(analysisDocumentHash(reordered), analysisDocumentHash(above));
  const api = await serve(below, seconds);
  try {
    for (const document of [below, at, above]) {
      api.state.analysis = analysisRow(document);
      const { status, body } = await api.propose();
      assert.equal(status, 200);
      assert.equal(body.analysisSha256, analysisDocumentHash(document));
      assert.equal(body.cuts.length, 100);
    }
  } finally {
    await api.close();
  }
});
