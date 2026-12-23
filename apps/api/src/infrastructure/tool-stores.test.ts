import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AddTimedCaption,
  Clip,
  DEFAULT_CAPTION_STYLE,
  Timeline,
  Track,
  applyCommand,
  frameRate,
  instant,
  projectId,
  segmentCaptionWords,
  userId,
} from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import type { Pool } from "pg";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { PostgresCaptionEdits } from "./postgres-caption-edits.js";
import { PostgresTimelineStore } from "./postgres-timeline-store.js";
import { timelineProposals } from "./timeline-proposals.js";

const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1));
const PROJECT = projectId(id(2));
const [TIMELINE, TRACK, CLIP, SOURCE, CAPTION] = [id(3), id(4), id(5), id(6), id(7)];

function captionedTimeline(): Timeline {
  const timeline = new Timeline(TIMELINE, PROJECT, instant(0n), {
    composition: {
      width: 640,
      height: 360,
      frameRate: frameRate(30n, 1n),
      durationUs: 2_000_000n,
    },
    sources: [{ id: SOURCE, kind: "video", durationUs: 2_000_000n }],
    tracks: [
      new Track(TRACK, TIMELINE, "video", [
        new Clip(CLIP, TRACK, 0n, 2_000_000n, { sourceId: SOURCE }),
      ]),
    ],
  });
  const rules = {
    maxCharacters: 16,
    maxLines: 2,
    maxCharactersPerSecond: 24,
    minDurationUs: "500000",
  };
  const words = [{ text: "hello", startUs: "0", endUs: "1000000", confidence: 1 }];
  return applyCommand(
    timeline,
    AddTimedCaption(id(8), TIMELINE, {
      caption: {
        schemaVersion: "1.0.0",
        id: CAPTION,
        createdBy: OWNER,
        assetId: SOURCE,
        sourceSha256: "a".repeat(64),
        sourceDurationUs: "2000000",
        evidence: { kind: "media-analysis", documentSha256: "b".repeat(64), version: "1.0.0" },
        style: DEFAULT_CAPTION_STYLE,
        rules,
        blocks: segmentCaptionWords(words, "2000000", rules),
      },
    }),
  ).timeline;
}

/** Every statement of a settlement, in order. */
const SETTLEMENT = [
  "SELECT id FROM tool_executions WHERE id=$1 FOR UPDATE",
  "AS rejection_cost",
  "UPDATE tool_executions SET outcome",
  "SELECT project_id,cost_micros::text",
  "UPDATE tool_cost_reservations",
  "INSERT INTO tool_budget_transitions",
  "COMMIT",
];

/**
 * Answers the statements of an edit as a healthy database would, except that the first
 * settlement statement containing `stall` times out. The next statement works again.
 */
function stallingDatabase(stall: string) {
  const snapshot = captionedTimeline().toSnapshot();
  const stateSha256 = contentHash(snapshot);
  const settled: { outcome: unknown; code: unknown; cost: unknown }[] = [];
  let settling = false;
  let stalled = false;
  let pending: (typeof settled)[number] | undefined;
  let timelineWrites = 0;
  let captionInput: unknown;
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes(SETTLEMENT[0]!)) settling = true;
    if (settling && !stalled && sql.includes(stall)) {
      stalled = true;
      throw new DatabaseUnavailable(new Error("SECRET_CANARY statement timeout"));
    }
    if (sql === "COMMIT" || sql === "ROLLBACK") {
      if (sql === "COMMIT" && pending) settled.push(pending);
      pending = undefined;
      settling = false;
    }
    if (sql.includes("INSERT INTO editing_caption_commands")) captionInput = values[5];
    if (sql.includes("UPDATE editing_timelines")) timelineWrites++;
    const rows = (): unknown[] => {
      if (sql.includes("SELECT m.role FROM")) return [{ role: "owner" }];
      if (sql.includes("SELECT t.snapshot")) return [{ snapshot, state_sha256: stateSha256 }];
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
        pending = { outcome, code, cost };
        return [{ id: execution, outcome, code, cost_micros: String(cost) }];
      }
      if (sql.includes("SELECT project_id,cost_micros::text"))
        return [{ project_id: PROJECT, cost_micros: "0" }];
      if (sql.includes("AND status='admitted'")) return [{ input_sha256: captionInput }];
      return [];
    };
    return { rows: rows(), rowCount: 1 };
  };
  const pool = { query, connect: async () => ({ query, release: () => undefined }) };
  return {
    pool: pool as unknown as Pool,
    stateSha256,
    settled,
    stalled: () => stalled,
    timelineWrites: () => timelineWrites,
  };
}
type Database = ReturnType<typeof stallingDatabase>;

const propose = (operation: "trim-video" | "split-video", input: Record<string, string>) => {
  return (database: Database) =>
    timelineProposals(database.pool, new PostgresTimelineStore(database.pool)).propose(
      OWNER,
      PROJECT,
      TIMELINE,
      operation,
      input,
    );
};
let requests = 100;
const edits: Record<string, (database: Database) => Promise<unknown>> = {
  trim: propose("trim-video", { clipId: CLIP, startUs: "0", endUs: "1000000" }),
  split: propose("split-video", { clipId: CLIP, atUs: "1000000" }),
  // The client makes a new request id for each attempt.
  caption: (database) =>
    new PostgresCaptionEdits(database.pool).execute(OWNER, PROJECT, TIMELINE, {
      requestId: id(requests++),
      stateSha256: database.stateSha256,
      operation: "update-caption-style",
      input: { captionId: CAPTION, style: { ...DEFAULT_CAPTION_STYLE, fontSize: 24 } },
    }),
};

// ProjectExceptionFilter answers DatabaseUnavailable with the sanitized 503; see problem-response.test.
for (const [name, edit] of Object.entries(edits))
  test(`a timeout while settling a successful ${name} is an outage, and the edit can be repeated`, async () => {
    for (const statement of SETTLEMENT) {
      const database = stallingDatabase(statement);
      await assert.rejects(
        () => edit(database),
        (error) => {
          assert.ok(error instanceof DatabaseUnavailable, `${statement}: ${String(error)}`);
          assert.equal(error.message, "The database is unavailable.");
          return true;
        },
      );
      assert.ok(database.stalled(), statement);
      assert.deepEqual(
        database.settled,
        [{ outcome: "failed", code: "audit_recovery_failed", cost: 0 }],
        statement,
      );
      assert.equal(database.timelineWrites(), 0, statement);

      await edit(database);
      assert.deepEqual(database.settled[1], { outcome: "succeeded", code: null, cost: 0 });
    }
  });
