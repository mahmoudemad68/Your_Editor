import { parseCommand, type EditCommand } from "@editagent/domain";
import type { LibraryUse } from "@editagent/tool-sdk";
import { AgentError } from "./contracts.js";

/** The only command shapes that a reviewed step may publish or replay. A trim, split, range removal,
 * reframe, caption, caption style, mix, music or B-roll step has exactly one command. A highlight step inserts one or more video clips
 * and then removes the original range from the start of the timeline. The first command is bound to
 * the receipt. */
export function checkedStepCommands(
  tool: string,
  receiptId: string,
  raw: readonly unknown[],
): readonly EditCommand[] {
  if (raw.length < 1 || raw.length > 100) throw new AgentError("invalid_input");
  const commands = raw.map(parseCommand),
    types = commands.map((c) => c.type),
    last = commands.at(-1)!;
  const single = new Map([
    ["editing.trim-video", "TrimClip"],
    ["editing.split-video", "SplitClip"],
    ["editing.remove-ranges", "RemoveRanges"],
    ["editing.reframe-video", "ReframeTimeline"],
    ["editing.add-caption", "AddTimedCaption"],
    ["editing.update-caption-style", "UpdateCaptionStyle"],
    ["editing.mix-audio", "SetAudioMix"],
    ["editing.select-music", "AddMusic"],
    ["editing.insert-broll", "AddBroll"],
  ]).get(tool);
  const allowed =
    single !== undefined
      ? types.join() === single
      : tool === "editing.select-highlights" &&
        commands.length > 1 &&
        commands
          .slice(0, -1)
          .every((c) => c.type === "InsertClip" && c.payload.clip.kind === "video") &&
        last.type === "DeleteRange" &&
        last.payload.startUs === "0" &&
        last.payload.fragments.length === 0;
  if (
    !allowed ||
    commands[0]!.id !== receiptId ||
    new Set(commands.map((c) => c.id)).size !== commands.length
  )
    throw new AgentError("invalid_input");
  return commands;
}

/** What a step takes from the asset registry. The two tools behind these commands choose footage and
 * music there and nowhere else. */
export function libraryUse([command]: readonly EditCommand[]): LibraryUse | null {
  if (command?.type === "AddBroll") return { category: "broll", sources: command.payload.sources };
  if (command?.type === "AddMusic") return { category: "music", sources: [command.payload.source] };
  return null;
}
