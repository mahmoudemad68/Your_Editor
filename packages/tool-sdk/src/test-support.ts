import { createHash } from "node:crypto";
import type { StoredAnalysisRow } from "./infrastructure/stored-analysis.js";
import { type ToolManifest, type ITool, type ToolResult } from "./registry.js";
import {
  type ToolAuditRepository,
  type ExecutionRecord,
  type ExecutionOutcome,
  type ToolAuthority,
  type AuditSettlement,
} from "./executor.js";
import {
  decideMemoryWrite,
  type CreativeMemoryStore,
  type CreativeMemoryWrite,
  type StoredCreativeMemory,
} from "./memory-store.js";
import { ToolError, analysisEvidenceHash } from "./validation.js";
import { EMPTY_CREATIVE_MEMORY, type ComponentManifestV1 } from "@editagent/domain";
import type { ComponentCatalog } from "./component-tools.js";
export const ids = {
  owner: "018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f",
  viewer: "018f6b6e-7c3a-7222-8d3e-9c0b1a2d3e4f",
  project: "018f6b6e-7c3a-7333-8d3e-9c0b1a2d3e4f",
  tool: "018f6b6e-7c3a-7444-8d3e-9c0b1a2d3e4f",
  timeline: "018f6b6e-7c3a-7555-8d3e-9c0b1a2d3e4f",
  track: "018f6b6e-7c3a-7666-8d3e-9c0b1a2d3e4f",
  command: "018f6b6e-7c3a-7777-8d3e-9c0b1a2d3e4f",
  caption: "018f6b6e-7c3a-7888-8d3e-9c0b1a2d3e4f",
};
export const textSha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** The row that the writer and the trigger of migration 0033 leave for a document. */
export function recordedAnalysis(document: unknown): StoredAnalysisRow {
  const text = JSON.stringify(document);
  return {
    document: text,
    document_sha256: analysisEvidenceHash(document),
    document_text_sha256: textSha256(text),
  };
}
export const objectSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: { type: "string", minLength: 1, maxLength: 128 } },
};
export function manifest(change: Partial<ToolManifest> = {}): ToolManifest {
  return {
    schemaVersion: 1,
    id: ids.tool,
    name: "test.echo",
    version: "1.0.0",
    description: "A fixed test echo",
    inputSchema: objectSchema,
    outputSchema: objectSchema,
    permissions: ["project.read"],
    capabilities: ["audio"],
    estimatedCostMicros: 1,
    maximumCostMicros: 10,
    timeoutMs: 1000,
    mutating: false,
    validationRules: [],
    ...change,
  };
}
export function tool(execute: (input: unknown) => Promise<ToolResult> | ToolResult): ITool {
  return {
    start(input) {
      return {
        result: Promise.resolve().then(() => execute(input)),
        cancel: async () => undefined,
      };
    },
  };
}
export class MemoryAudit implements ToolAuditRepository {
  readonly rows = new Map<string, ExecutionRecord>();
  readonly reserved = new Map<string, number>();
  constructor(private readonly budget = 1000) {}
  async begin(r: ExecutionRecord): Promise<void> {
    this.rows.set(r.id, r);
  }
  async reserve(id: string, _project: string, cost: number): Promise<void> {
    if ([...this.reserved.values()].reduce((a, b) => a + b, 0) + cost > this.budget)
      throw new ToolError("budget_exceeded");
    this.reserved.set(id, cost);
    this.rows.set(id, { ...this.rows.get(id)!, costMicros: cost, costBasis: "reserved" });
  }
  readonly started = new Set<string>();
  async markStarted(id: string): Promise<void> {
    if (this.rows.get(id)?.outcome !== "running") throw new ToolError("timed_out");
    this.started.add(id);
  }
  async finish(
    id: string,
    outcome: Exclude<ExecutionOutcome, "running">,
    code: string | null,
    cost: number,
    settlement: AuditSettlement = {},
  ): Promise<ExecutionRecord> {
    const r = this.rows.get(id)!;
    if (r.outcome !== "running") return r;
    const next = {
      ...r,
      outcome,
      code,
      costMicros: cost,
      finishedAtMs: settlement.finishedAtMs ?? Date.now(),
      durationMs: (settlement.finishedAtMs ?? Date.now()) - r.startedAtMs,
      cleanupStatus:
        r.cleanupStatus === "failed" ? "failed" : (settlement.cleanupStatus ?? "not_required"),
      cleanupCode:
        r.cleanupStatus === "failed" || settlement.cleanupStatus === "failed"
          ? ("cleanup_unconfirmed" as const)
          : null,
      costBasis:
        settlement.costBasis ??
        (outcome === "succeeded" ? ("actual" as const) : ("reserved" as const)),
    };
    this.reserved.set(id, cost);
    this.rows.set(id, next);
    return next;
  }
  async noteCleanupFailure(id: string): Promise<void> {
    const r = this.rows.get(id)!;
    if (r.outcome === "running")
      this.rows.set(id, { ...r, cleanupStatus: "failed", cleanupCode: "cleanup_unconfirmed" });
  }
  async requestStop(id: string, code: "cancelled" | "timed_out"): Promise<void> {
    const r = this.rows.get(id)!;
    if (r.outcome === "running") this.rows.set(id, { ...r, stopCode: r.stopCode ?? code });
  }
  async confirmCleanup(): Promise<void> {}
  async recoverAdmissions(): Promise<readonly ExecutionRecord[]> {
    return [];
  }
  async pendingRemote(): Promise<readonly ExecutionRecord[]> {
    return [];
  }
  async attachJob(id: string, jobId: string): Promise<void> {
    this.rows.set(id, { ...this.rows.get(id)!, jobId });
  }
  async get(id: string): Promise<ExecutionRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async list(projectId: string, limit: number): Promise<readonly ExecutionRecord[]> {
    return [...this.rows.values()].filter((r) => r.projectId === projectId).slice(0, limit);
  }
}
/** The rows of the memory table. A second store over the same rows is a restarted process. The
 * PostgreSQL store also checks the role, the timeline and the fonts itself. */
export class MemoryStore implements CreativeMemoryStore {
  constructor(
    readonly rows: (CreativeMemoryWrite & StoredCreativeMemory)[] = [],
    private readonly timelineSha256: () => string = () => "0".repeat(64),
  ) {}
  async read(projectId: string): Promise<StoredCreativeMemory | null> {
    const row = this.rows.filter((r) => r.projectId === projectId).at(-1);
    return row
      ? { revision: row.revision, timelineSha256: row.timelineSha256, memory: row.memory }
      : null;
  }
  async record(write: CreativeMemoryWrite, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const before = await this.read(write.projectId),
      memory = decideMemoryWrite(before?.memory ?? EMPTY_CREATIVE_MEMORY, write);
    if (!memory)
      return {
        ...(before ?? { revision: 0, timelineSha256: null, memory: EMPTY_CREATIVE_MEMORY }),
        changed: false,
      };
    const stored = {
      revision: (before?.revision ?? 0) + 1,
      timelineSha256: write.timelineId === null ? null : this.timelineSha256(),
      memory,
    };
    this.rows.push({ ...write, ...stored });
    return { ...stored, changed: true };
  }
}
export const authority: ToolAuthority = {
  authorize: async (c, p) => {
    if (
      c.callerId !== ids.owner ||
      c.projectId !== ids.project ||
      (c.resource.kind === "project" && c.resource.id !== ids.project) ||
      (p.includes("timeline.propose") && c.resource.kind !== "timeline")
    )
      throw new ToolError("denied");
  },
  timeline: async () => {
    throw new ToolError("missing_timeline");
  },
};
export const call = {
  name: "test.echo",
  version: "1.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "project" as const, id: ids.project },
  input: { text: "hello" },
};
const component = (
  name: string,
  category: ComponentManifestV1["category"],
  aspectRatios: ComponentManifestV1["aspectRatios"],
): ComponentManifestV1 => ({
  schemaVersion: "1.0.0",
  name,
  version: "1.0.0",
  description: `The ${name} of the tests.`,
  category,
  propsSchema: {
    type: "object",
    properties: { text: { type: "string", minLength: 1, maxLength: 20 } },
    required: ["text"],
    additionalProperties: false,
  },
  duration: { minimumUs: "100000", maximumUs: "2000000", defaultUs: "1000000" },
  aspectRatios,
  requiredFonts: [],
  tags: ["test"],
  source: "builtin",
  trustLevel: "trusted",
  preview: { props: { text: "Example" }, atUs: "0" },
});
/** Plays the component registry of `packages/components`, which this package may not import. */
export const componentCatalog: ComponentCatalog = {
  list: () => [
    component("card", "title", ["9:16"]),
    component("note", "text", ["16:9", "9:16", "1:1"]),
    component("wipe", "transition", ["16:9", "9:16", "1:1"]),
  ],
  check(_component, props) {
    const text = (props as { text?: unknown }).text;
    return typeof text === "string" && text.length <= 20 && Object.keys(props as object).length < 2
      ? []
      : [{ field: "/text", rule: "invalid_type" }];
  },
};
