import type { Timeline } from "@editagent/domain";
import type { LoopConfiguration } from "@editagent/schemas";
import type { RunPermission, RunToolGrant } from "@editagent/tool-sdk";

type Capability = LoopConfiguration["requiredCapabilities"][number];
/** Permissions follow the capabilities stored with the run at admission. A capability without
 * an entry grants nothing. Rendering is a permission of the trusted orchestrator and has no
 * tool: no model reply can request it. */
const capabilities: Partial<
  Record<Capability, { permissions: readonly RunPermission[]; tool?: string; version?: string }>
> = {
  trim: { permissions: ["media.read", "project.write"], tool: "editing.trim-video" },
  split: { permissions: ["media.read", "project.write"], tool: "editing.split-video" },
  // Filler words, repetitions and explicit ranges. `remove_silences` has no entry while CP2 is
  // NOT_MET, and validateEditPlan refuses silence ranges inside this tool as well.
  remove_ranges: { permissions: ["media.read", "project.write"], tool: "editing.remove-ranges" },
  highlights: {
    permissions: ["media.read", "project.write"],
    tool: "editing.select-highlights",
  },
  reframe: { permissions: ["media.read", "project.write"], tool: "editing.reframe-video" },
  timed_captions: { permissions: ["media.read", "project.write"], tool: "editing.add-caption" },
  // US-415: one change of a revision.
  caption_style: {
    permissions: ["media.read", "project.write"],
    tool: "editing.update-caption-style",
  },
  audio_mix: {
    permissions: ["media.read", "project.write"],
    tool: "editing.mix-audio",
    version: "2.0.0",
  },
  // US-414: only with the mood that the creator set at admission. See `withRunTarget`.
  music: { permissions: ["media.read", "project.write"], tool: "editing.select-music" },
  // US-413: only when the creator asked for it at admission. See `withRunTarget`.
  broll: { permissions: ["media.read", "project.write"], tool: "editing.insert-broll" },
  creative_memory: { permissions: ["memory.write"], tool: "memory.record-style" },
  render: { permissions: ["render"] },
};
/** Derived only from the durable run, its stored configuration and its frozen source timeline,
 * so a resumed run gets the same grant. Model output is not an input. */
export function runToolGrant(
  runId: string,
  callerId: string,
  target: { projectId: string; timelineId: string },
  configuration: Pick<LoopConfiguration, "requiredCapabilities" | "creator">,
  source: Timeline,
): RunToolGrant {
  const granted = [...new Set<Capability>(configuration.requiredCapabilities)].flatMap(
    (c) => capabilities[c] ?? [],
  );
  return {
    runId,
    callerId,
    projectId: target.projectId,
    timelineId: target.timelineId,
    creativity: configuration.creator.creativity,
    permissions: [...new Set(granted.flatMap((g) => g.permissions))],
    tools: granted.flatMap((g) =>
      g.tool ? [{ name: g.tool, version: g.version ?? "1.0.0" }] : [],
    ),
    assetIds: source.sources.map((s) => s.id),
  };
}
