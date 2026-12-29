import { applyCommand, Timeline } from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import { AgentError, type AgentExport } from "./contracts.js";
import { restoredCaption, type PinnedTranscripts } from "./export-commands.js";
import { checkedStepCommands } from "./step-commands.js";

/** Offline command replay, never a tool invocation or publication API. The
 * operator supplies an authorized immutable original snapshot matching the hash.
 * Every intermediate hash must match the atomic ledger receipt. An export has no words, so a run
 * with captions also needs the analysis that its caption command pins. */
export function replayAgentCommands(
  original: unknown,
  pages: readonly AgentExport[],
  transcripts?: PinnedTranscripts,
): Timeline {
  if (pages.length === 0 || pages.length > 256) throw new AgentError("invalid_input");
  let timeline = Timeline.restore(original);
  const first = pages[0]!,
    source = first.run.source;
  if (
    !source ||
    source.timelineId !== timeline.id ||
    first.run.projectId !== timeline.projectId ||
    contentHash(original) !== source.stateSha256
  )
    throw new AgentError("conflict");
  let sequence = 0;
  const receipts = new Set<string>();
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]!;
    if (
      page.run.id !== first.run.id ||
      !["1.0.0", "1.1.0"].includes(page.schemaVersion) ||
      page.throughSequence !== first.throughSequence ||
      page.events.length > 100 ||
      page.replay.effects !== "never_reexecute_tools" ||
      contentHash(page.run.source) !== contentHash(source) ||
      (index === pages.length - 1) !== (page.nextCursor === null)
    )
      throw new AgentError("invalid_input");
    for (const event of page.events) {
      if (event.sequence !== ++sequence || event.runId !== first.run.id)
        throw new AgentError("invalid_input");
    }
    const succeeded = new Map(
      page.events
        .filter((e) => e.kind === "tool_result" && e.tool?.outcome === "succeeded")
        .map((e) => [e.tool!.receiptId, e.tool!.name]),
    );
    if (succeeded.size !== page.replay.commands.length) throw new AgentError("invalid_input");
    for (const receipt of page.replay.commands) {
      const tool = succeeded.get(receipt.receiptId);
      if (
        tool === undefined ||
        receipts.has(receipt.receiptId) ||
        receipt.basisSha256 !== contentHash(timeline.toSnapshot())
      )
        throw new AgentError("conflict");
      const commands = receipt.commands.map((command) =>
        command.type === "AddTimedCaption"
          ? restoredCaption(timeline, command, transcripts)
          : command,
      );
      for (const command of checkedStepCommands(tool, receipt.receiptId, commands))
        timeline = applyCommand(timeline, command).timeline;
      if (contentHash(timeline.toSnapshot()) !== receipt.resultSha256)
        throw new AgentError("conflict");
      receipts.add(receipt.receiptId);
    }
  }
  if (sequence !== first.throughSequence) throw new AgentError("invalid_input");
  return timeline;
}
