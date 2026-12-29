/** Captions from long analyses, through the real routes, tool executor and adapters. Only the SQL
 * connection is a stub; locks and the real tables are in timeline-editor.integration.test. */
import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { configurationHash } from "@editagent/analysis-core";
import {
  Clip,
  DEFAULT_CAPTION_STYLE,
  Project,
  Timeline,
  Track,
  frameRate,
  instant,
  projectId,
  userId,
  type TimelineSnapshot,
} from "@editagent/domain";
import { parseMediaAnalysis } from "@editagent/schemas";
import { ToolError, analysisDocumentHash, contentHash } from "@editagent/tool-sdk";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { TimelineCaptions } from "./application/timeline-captions.js";
import { createApiApplication } from "./create-api-application.js";
import { longAnalysis } from "./fixtures/long-analysis.js";
import { analysisRow } from "./fixtures/stored-analysis.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import { PostgresCaptionEdits } from "./infrastructure/postgres-caption-edits.js";
import { bindActor } from "./presentation/actor.js";

const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const LIMIT = 1_048_576,
  OWNER = userId(id(1)),
  PROJECT = projectId(id(2)),
  [TIMELINE, TRACK, ASSET] = [id(3), id(4), id(6)],
  SOURCE_SHA = "a".repeat(64),
  KEPT_US = 60_000_000n;
const size = (document: unknown) => Buffer.byteLength(JSON.stringify(document));
const tooLarge = (error: unknown) => error instanceof ToolError && error.code === "invalid_json";

/** A cut that keeps the first minute: the captions of the whole source do not fit one command. */
function shortCut(seconds: number): TimelineSnapshot {
  return new Timeline(TIMELINE, PROJECT, instant(0n), {
    composition: { width: 640, height: 360, frameRate: frameRate(25n, 1n), durationUs: KEPT_US },
    sources: [{ id: ASSET, kind: "video", durationUs: BigInt(seconds) * 1_000_000n }],
    tracks: [
      new Track(TRACK, TIMELINE, "video", [
        new Clip(id(5), TRACK, 0n, KEPT_US, { sourceId: ASSET }),
      ]),
    ],
  }).toSnapshot();
}

/** One timeline, one analysis and one caption receipt, behind the statements of the adapters. */
function database(initial: unknown, seconds: number) {
  const snapshot = shortCut(seconds),
    state = {
      analysis: analysisRow(initial),
      reads: 0,
      row: { snapshot: snapshot as unknown, state_sha256: contentHash(snapshot) },
      receipt: null as Record<string, unknown> | null,
      executed: [] as unknown[],
    };
  const answer = (sql: string, values: unknown[]): unknown[] => {
    const json = (n: number) => JSON.parse(values[n] as string) as unknown;
    if (sql.includes("SELECT m.role FROM")) return [{ role: "owner" }];
    if (sql.includes("a.document::text")) {
      state.reads++;
      return [null, SOURCE_SHA].includes(values[2] as string | null)
        ? [
            {
              ...state.analysis,
              source_sha256: SOURCE_SHA,
              duration: String(seconds * 1_000_000),
            },
          ]
        : [];
    }
    if (sql.includes("SELECT t.snapshot")) return [state.row];
    if (sql.startsWith("UPDATE editing_timelines")) {
      const at = sql.includes("snapshot=$3") ? 2 : 1;
      state.row = { snapshot: json(at), state_sha256: values[at + 1] as string };
    }
    if (sql.startsWith("INSERT INTO editing_caption_commands"))
      state.receipt = { id: values[0], input_sha256: values[5], status: "admitted" };
    if (sql.startsWith("UPDATE editing_caption_commands"))
      state.receipt = sql.includes("'undone'")
        ? { ...state.receipt, status: "undone" }
        : { ...state.receipt, status: "committed", inverse: json(2), result_sha256: values[3] };
    if (sql.startsWith("SELECT * FROM editing_caption_commands WHERE id="))
      return state.receipt ? [state.receipt] : [];
    if (sql.includes("AS total")) return [{ total: "0" }];
    if (sql.includes("AS rejection_cost"))
      return [
        {
          held: "0",
          rejection_cost: null,
          evidence: null,
          in_process: true,
          stop_code: null,
          deadline_at_ms: "2",
          now_ms: "1",
        },
      ];
    if (sql.includes("UPDATE tool_executions SET outcome")) {
      const [execution, outcome, code, cost] = values;
      state.executed.push(outcome === "succeeded" ? outcome : code);
      return [{ id: execution, outcome, code, cost_micros: String(cost) }];
    }
    if (sql.includes("SELECT project_id,cost_micros::text"))
      return [{ project_id: PROJECT, cost_micros: "0" }];
    return [];
  };
  const query = async (sql: string, values: unknown[] = []) => ({
    rows: answer(sql, values),
    rowCount: 1,
  });
  const pool = { query, connect: async () => ({ query, release: () => undefined }) };
  return { state, pool: pool as unknown as Pool };
}

interface Answer {
  timeline: TimelineSnapshot;
  stateSha256: string;
  sourceSha256: string;
  analysisSha256: string;
}
async function serve(initial: unknown, seconds: number) {
  const { state, pool } = database(initial, seconds),
    projects = new InMemoryProjectRepository(),
    now = () => instant(1000n);
  await projects.save(Project.create(PROJECT, "Demo", OWNER, now()), null);
  const app = await createApiApplication(
    {
      timelineCaptions: new TimelineCaptions(new PostgresCaptionEdits(pool)),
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
  const { port } = app.getHttpServer().address() as { port: number },
    route = `http://127.0.0.1:${port}/projects/${PROJECT}/timelines/${TIMELINE}/captions`;
  const call = async (path: string, body?: object) => {
    const response = await fetch(
      route + path,
      body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return { status: response.status, body: (await response.json()) as Answer };
  };
  return { state, call, source: () => call(`/sources/${ASSET}`), close: () => app.close() };
}
let requests = 100;
const addition = (stateSha256: string, analysisSha256: string) => ({
  requestId: id(requests++),
  stateSha256,
  assetId: ASSET,
  sourceSha256: SOURCE_SHA,
  analysisSha256,
  style: DEFAULT_CAPTION_STYLE,
});

test("captions of a 30 minute analysis are pinned, added and undone", async () => {
  const seconds = 1800,
    document = longAnalysis(ASSET, SOURCE_SHA, seconds),
    api = await serve(document, seconds),
    original = api.state.row;
  // Without this the test would not cover the limit that it is about.
  assert.ok(size(document) > 2 * LIMIT);
  assert.throws(() => contentHash(document), tooLarge);
  try {
    const { status, body: source } = await api.source();
    assert.equal(status, 200);
    assert.deepEqual(source, {
      assetId: ASSET,
      sourceSha256: SOURCE_SHA,
      analysisSha256: configurationHash(document),
    });
    assert.equal(api.state.reads, 1);

    const pin = source.analysisSha256,
      refused = async (change: object = {}) => {
        const request = { ...addition(original.state_sha256, pin), ...change };
        assert.equal((await api.call("", request)).status, 409);
        assert.equal(api.state.executed.pop(), "invalid_subject");
        assert.deepEqual(api.state.row, original);
      };
    await refused({ analysisSha256: "e".repeat(64) });
    await refused({ sourceSha256: "e".repeat(64) });
    // Only the last measurement or the last word differs, far beyond the first MiB.
    const louder = structuredClone(document),
      reworded = structuredClone(document),
      { audio } = louder.sections,
      { transcript } = reworded.sections;
    assert.ok(audio.status === "completed" && transcript.status === "completed");
    audio.data.waveformPeaks!.at(-1)!.maximum += 0.01;
    transcript.data.segments.at(-1)!.words.at(-1)!.text = "other";
    for (const changed of [louder, reworded])
      for (const stored of [
        analysisRow(changed),
        // The same change of the stored bytes alone, with the recorded hashes of the pinned document.
        { ...analysisRow(document), document: JSON.stringify(changed) },
      ]) {
        api.state.analysis = stored;
        await refused();
        assert.equal((await api.source()).body.analysisSha256, configurationHash(changed));
      }
    // An analysis from before migration 0033 has the same pin.
    api.state.analysis = {
      ...analysisRow(document),
      document_sha256: null,
      document_text_sha256: null,
    };
    assert.deepEqual((await api.source()).body, source);
    api.state.analysis = analysisRow(document);
    const stale = await api.call("", addition("e".repeat(64), pin));
    assert.equal(stale.status, 409);
    assert.deepEqual(api.state.executed, []);

    const added = await api.call("", addition(original.state_sha256, pin));
    assert.equal(added.status, 201);
    const [caption] = added.body.timeline.captionsV1!;
    assert.equal(caption!.evidence.documentSha256, pin);
    assert.equal(caption!.blocks.flatMap((b) => b.lines.flat()).length, 150);

    const undo = (stateSha256: string) =>
      api.call(`/${api.state.receipt!.id}/undo`, { stateSha256 });
    assert.equal((await undo(original.state_sha256)).status, 409);
    assert.equal((await undo(added.body.stateSha256)).status, 201);
    assert.deepEqual(api.state.row, original);
  } finally {
    await api.close();
  }
});

test("an analysis is pinned the same way on both sides of 1 MiB", async () => {
  // A length close to the limit; segment text then fills the document to an exact size.
  const seconds = 600,
    sized = (bytes: number) => {
      const document = structuredClone(longAnalysis(ASSET, SOURCE_SHA, seconds)),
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
    [below, at, above] = [sized(LIMIT - 1), sized(LIMIT), sized(LIMIT + 1)];
  // Up to the limit the pin is the value that is stored in existing captions.
  for (const document of [below, at])
    assert.equal(configurationHash(document), contentHash(document));
  assert.throws(() => contentHash(above), tooLarge);
  const api = await serve(below, seconds);
  try {
    const pins = new Set<string>();
    for (const document of [below, at, above]) {
      // The caption reader has its own copy of the hash, because of the layer rules.
      assert.equal(analysisDocumentHash(document), configurationHash(document));
      // Key order is not content: PostgreSQL returns jsonb keys in its own order.
      api.state.analysis = analysisRow(Object.fromEntries(Object.entries(document).reverse()));
      const { status, body } = await api.source();
      assert.equal(status, 200);
      assert.equal(body.analysisSha256, configurationHash(document));
      pins.add(body.analysisSha256);
      const added = await api.call("", addition(api.state.row.state_sha256, body.analysisSha256));
      assert.equal(added.status, 201);
      assert.equal(
        (await api.call(`/${api.state.receipt!.id}/undo`, { stateSha256: added.body.stateSha256 }))
          .status,
        201,
      );
    }
    assert.equal(pins.size, 3);
  } finally {
    await api.close();
  }
});
