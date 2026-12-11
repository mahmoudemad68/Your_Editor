import type { AgentRunView, SampleRunAudit } from "../../contracts/agent-port";
import type { RunHistoryEntry, SamplePromptSummary } from "../../contracts/history-port";
import { notFound, success } from "../../contracts/capability-outcome";
import type { DemoFixture } from "./fixtures";
import { copy } from "./outcomes";
import type { DemoRuntime } from "./runtime";

const STATE = "run-history";
function isIdentifiers(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

export function createSampleRunArchive(runtime: DemoRuntime, fixture: DemoFixture) {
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
  const undone = new Set(runtime.readState(STATE, isIdentifiers) ?? []);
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

  function read(id: string): AgentRunView | undefined {
    const prompt = summaries.find((item) => item.runId === id);
    if (!prompt) return;
    const approved = id === appliedId;
    const waiting = id === requestedId;
    const audit: SampleRunAudit = {
      title: prompt.title,
      approval: approved ? "approved" : waiting ? "requested" : "not-reached",
      changes: approved
        ? changes.map((change) => ({ ...change, undone: undone.has(change.id) }))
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

  return {
    read,
    list(): readonly RunHistoryEntry[] {
      return summaries.map((summary, index) => {
        const run = read(summary.runId)!;
        return {
          runId: summary.runId,
          summary: summary.title,
          status: run.status,
          createdAt: String(BigInt(fixture.project.updatedAt) - BigInt(index * 60_000)),
          archived: true,
          approval: run.sampleAudit!.approval,
          appliedCount: run.appliedChanges.length,
        };
      });
    },
    prompts: () => copy(summaries),
    undo(id: string, changeId?: string) {
      if (
        id !== appliedId ||
        (changeId !== undefined && !changes.some((change) => change.id === changeId))
      )
        return notFound<AgentRunView>();
      for (const change of changes) {
        if (changeId === undefined || change.id === changeId) undone.add(change.id);
      }
      runtime.writeState(STATE, [...undone]);
      return success(read(id)!);
    },
  };
}

export type SampleRunArchive = ReturnType<typeof createSampleRunArchive>;
