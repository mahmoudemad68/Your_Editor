import type { EditCommand, Timeline } from "@editagent/domain";
import { contentHash, timedCaptionCommand, type CaptionEvidenceReader } from "@editagent/tool-sdk";
import { AgentError, type ExportedCaption, type ExportedCommand } from "./contracts.js";

/** The transcript that a caption command was made from. */
export type PinnedTranscript = Awaited<ReturnType<CaptionEvidenceReader["read"]>>;
/** Finds the words of the analysis that a caption pins. The operator reads them through an
 * authorized channel, like the original snapshot. */
export type PinnedTranscripts = (pin: {
  readonly assetId: string;
  readonly sourceSha256: string;
  readonly documentSha256: string;
}) => PinnedTranscript | undefined;

/** Leaves the spoken words out of an export. The hash says which blocks were there. */
export function exportedCommand(command: EditCommand): ExportedCommand {
  if (command.type !== "AddTimedCaption") return command;
  const { blocks, ...caption } = command.payload.caption;
  return { ...command, payload: { caption: { ...caption, blocksSha256: contentHash(blocks) } } };
}
/** Builds the caption again as the tool did, and accepts only exactly the exported one. */
export function restoredCaption(
  timeline: Timeline,
  exported: ExportedCaption,
  transcripts: PinnedTranscripts | undefined,
): EditCommand {
  const { caption } = exported.payload,
    { assetId, sourceSha256 } = caption,
    { documentSha256 } = caption.evidence,
    evidence = transcripts?.({ assetId, sourceSha256, documentSha256 });
  if (!evidence) throw new AgentError("invalid_input");
  const command = timedCaptionCommand(timeline, {
    commandId: exported.id,
    createdBy: caption.createdBy,
    assetId,
    sourceSha256,
    documentSha256,
    style: caption.style,
    evidence,
  });
  if (contentHash(exportedCommand(command)) !== contentHash(exported))
    throw new AgentError("conflict");
  return command;
}
