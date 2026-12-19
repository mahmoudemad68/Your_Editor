import type { AgentRunView, SampleRunAudit } from "../../contracts/agent-port";
import type { RunHistoryEntry, SamplePromptSummary } from "../../contracts/history-port";
import {
  cancelled,
  notFound,
  success,
  type CapabilityOutcome,
} from "../../contracts/capability-outcome";
import type { DemoFixture } from "./fixtures";
import { copy } from "./outcomes";
import type { DemoDatabase } from "./demo-database";

const STATE = "run-history";
function isIdentifiers(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

const archiveState = {
  store: STATE,
  name: STATE,
  accepts: isIdentifiers,
  fallback: [] as string[],
} as const;

export function createSampleRunArchive(database: DemoDatabase, fixture: DemoFixture) {
  const projectId = fixture.project.id;
  const prefix = projectId.replace("demo_project_", "demo_run_history_");
  const appliedId = `${prefix}_03`;
  const requestedId = `${prefix}_02`;
  const stoppedId = `${prefix}_01`;
  const changes = [
    {
      id: "opening",
      label: "Opening clip",
      before: "Opening pause included",
      after: "Opening pause trimmed",
    },
    {
      id: "length",
      label: "Timeline length",
      before: "Full sample length",
      after: "45-second cut",
    },
    {
      id: "captions",
      label: "Caption track",
      before: "No caption track",
      after: "Source-aligned captions added",
    },
  ];
  const summaries: readonly SamplePromptSummary[] = [
    {
      runId: appliedId,
      title: "45-second Reel edit",
      intent: "Make a short vertical cut, trim the opening pause and add source captions.",
    },
    {
      runId: requestedId,
      title: "Caption style revision",
      intent: "Try a higher-contrast sample caption preset with line-safe positioning.",
    },
    {
      runId: stoppedId,
      title: "Tighter opening cut",
      intent: "Shorten the first beat of the sample timeline.",
    },
  ];

  function view(id: string, undone: readonly string[]): AgentRunView | undefined {
    const prompt = summaries.find((item) => item.runId === id);
    if (!prompt) return;
    const approved = id === appliedId;
    const waiting = id === requestedId;
    const audit: SampleRunAudit = {
      title: prompt.title,
      approval: approved ? "approved" : waiting ? "requested" : "not-reached",
      changes: approved
        ? changes.map((change) => ({ ...change, undone: undone.includes(change.id) }))
        : [],
    };
    return {
      runId: id,
      projectId,
      status: approved ? "completed" : waiting ? "planning" : "cancelled",
      planSummary: [prompt.intent],
      stages: [
        { name: "Read source evidence", tool: "analysis.read", status: "completed" },
        {
          name: "Prepare edit plan",
          tool: null,
          status: approved || waiting ? "completed" : "skipped",
        },
        {
          name: "Review proposed changes",
          tool: null,
          status: approved ? "completed" : waiting ? "pending" : "skipped",
        },
        {
          name: "Apply sample changes",
          tool: "timeline.trim",
          status: approved ? "completed" : waiting ? "pending" : "skipped",
        },
      ],
      appliedChanges: audit.changes
        .filter((change) => !change.undone)
        .map((change) => change.after),
      stopReason: approved
        ? null
        : waiting
          ? "Waiting for approval. No timeline changes were applied."
          : "Stopped before execution. No timeline changes were applied.",
      provenance: fixture.provenance,
      sampleAudit: audit,
    };
  }

  async function update<T>(
    signal: AbortSignal | undefined,
    decide: (latest: string[]) => { value: CapabilityOutcome<T>; next?: string[] },
  ): Promise<CapabilityOutcome<T>> {
    try {
      return (await database.update(archiveState, decide, signal)).value;
    } catch {
      return signal?.aborted
        ? cancelled()
        : {
            kind: "error",
            message: "Sample history could not be saved or loaded.",
            retryable: true,
          };
    }
  }

  return {
    subscribe: (listener: () => void) => database.subscribe(STATE, listener),
    read(id: string, signal?: AbortSignal) {
      return update<AgentRunView>(signal, (latest) => {
        const run = view(id, latest);
        return { value: run ? success(run) : notFound("This sample run is not available.") };
      });
    },
    list(signal?: AbortSignal) {
      return update<readonly RunHistoryEntry[]>(signal, (latest) => ({
        value: success(
          summaries.map((summary, index) => {
            const run = view(summary.runId, latest)!;
            return {
              runId: summary.runId,
              summary: summary.title,
              status: run.status,
              createdAt: String(BigInt(fixture.project.updatedAt) - BigInt(index * 60_000)),
              archived: true,
              approval: run.sampleAudit!.approval,
              appliedCount: run.appliedChanges.length,
            };
          }),
        ),
      }));
    },
    prompts: () => copy(summaries),
    undo(id: string, changeId: string | undefined, signal?: AbortSignal) {
      return update<AgentRunView>(signal, (latest) => {
        const targets = changes.filter(
          (change) => changeId === undefined || change.id === changeId,
        );
        if (id !== appliedId || !targets.length) return { value: notFound() };
        const remaining = targets.filter(({ id }) => !latest.includes(id));
        if (!remaining.length) {
          return {
            value: { kind: "conflict", message: "These sample changes have already been undone." },
          };
        }
        const next = [...latest, ...remaining.map(({ id }) => id)];
        return { value: success(view(id, next)!), next };
      });
    },
  };
}

export type SampleRunArchive = ReturnType<typeof createSampleRunArchive>;
