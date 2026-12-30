/** The platform and the length that a creator set in fields of the run request. They are inputs of the
 * run like its timeline: stored at admission, never read out of a text and never changed. */
import {
  RunTargetSchema,
  platformPresets,
  type LoopConfiguration,
  type PlatformPreset,
  type RunTarget,
} from "@editagent/schemas";
import { contentHash } from "@editagent/tool-sdk";
import { AgentError } from "./contracts.js";

/** Both fields of an admission body, or null when it has neither. One without the other asks for a
 * short-form video whose platform or length nobody has set, and no text is read to fill the gap. A
 * length above the cap of the platform is a valid request: the run answers it with its refusal. */
export function admittedTarget(body: Readonly<Record<string, unknown>>): RunTarget | null {
  const { targetPlatform: platform, targetDurationUs: durationUs } = body;
  if (platform === undefined && durationUs === undefined) return null;
  if ((platform ?? null) === null || (durationUs ?? null) === null)
    throw new AgentError("target_required");
  const parsed = RunTargetSchema.safeParse({ platform, durationUs });
  if (!parsed.success || !platformPresets.some((p) => p.id === parsed.data.platform))
    throw new AgentError("invalid_input");
  return parsed.data;
}
export interface StoredTarget {
  readonly target_platform?: string | null;
  readonly target_duration_us?: string | null;
}
export const storedTarget = (row: StoredTarget): RunTarget | null =>
  (row.target_platform ?? null) === null && (row.target_duration_us ?? null) === null
    ? null
    : RunTargetSchema.parse({ platform: row.target_platform, durationUs: row.target_duration_us });
export const sameTarget = (a: RunTarget | null, b: RunTarget | null): boolean =>
  a?.platform === b?.platform && a?.durationUs === b?.durationUs;
/** The configuration with the target of its run. Null when the two do not fit: only a short-form run
 * can meet a target, and no configuration states one that the creator did not set. A run without a
 * target keeps its configuration, and so its hashes. */
export function withRunTarget(
  configuration: LoopConfiguration,
  target: RunTarget | null,
): LoopConfiguration | null {
  const stated =
    configuration.schemaVersion === "1.3.0" ? (configuration.shortForm.target ?? null) : null;
  if (!target) return stated ? null : configuration;
  if (configuration.schemaVersion !== "1.3.0" || (stated && !sameTarget(stated, target)))
    return null;
  return { ...configuration, shortForm: { ...configuration.shortForm, target } };
}
/** The target with the preset that it is measured against, which the frozen context keeps. */
export interface BoundTarget extends RunTarget {
  readonly presetSha256: string;
}
export const boundTarget = (
  target: RunTarget,
  presets: readonly PlatformPreset[],
): BoundTarget => ({
  platform: target.platform,
  durationUs: target.durationUs,
  presetSha256: contentHash(presets.find((p) => p.id === target.platform) ?? null),
});
