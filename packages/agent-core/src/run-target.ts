/** The platform, the length and the music that a creator set in fields of the run request. They are inputs of the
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

/** The fields of an admission body, or null when it has none. A platform, a length or music without the
 * others asks for a short-form video whose platform or length nobody has set, and no text is read to
 * fill the gap. No mood means no music. A
 * length above the cap of the platform is a valid request: the run answers it with its refusal. */
export function admittedTarget(body: Readonly<Record<string, unknown>>): RunTarget | null {
  const { targetPlatform: platform, targetDurationUs: durationUs, targetMusicMood } = body;
  if (platform === undefined && durationUs === undefined && targetMusicMood === undefined)
    return null;
  if ((platform ?? null) === null || (durationUs ?? null) === null)
    throw new AgentError("target_required");
  const parsed = RunTargetSchema.safeParse({ platform, durationUs, ...mood(targetMusicMood) });
  if (!parsed.success || !platformPresets.some((p) => p.id === parsed.data.platform))
    throw new AgentError("invalid_input");
  return parsed.data;
}
/** A run without music has no such key, so its target and every hash of it are as before US-414. */
const mood = <M>(musicMood: M | undefined): { readonly musicMood?: M } =>
  musicMood === undefined ? {} : { musicMood };
export interface StoredTarget {
  readonly target_platform?: string | null;
  readonly target_duration_us?: string | null;
  readonly target_music_mood?: string | null;
}
export const storedTarget = (row: StoredTarget): RunTarget | null =>
  [row.target_platform, row.target_duration_us, row.target_music_mood].every(
    (value) => (value ?? null) === null,
  )
    ? null
    : RunTargetSchema.parse({
        platform: row.target_platform,
        durationUs: row.target_duration_us,
        ...mood(row.target_music_mood ?? undefined),
      });
export const sameTarget = (a: RunTarget | null, b: RunTarget | null): boolean =>
  a?.platform === b?.platform && a?.durationUs === b?.durationUs && a?.musicMood === b?.musicMood;
/** The configuration with the target of its run. Null when the two do not fit: only a short-form run
 * can meet a target, and no configuration states one that the creator did not set. The mood brings the
 * capability that grants the music tool, and no configuration has it on its own. A run without a
 * target keeps its configuration, and so its hashes. */
export function withRunTarget(
  configuration: LoopConfiguration,
  target: RunTarget | null,
): LoopConfiguration | null {
  const stated =
    configuration.schemaVersion === "1.3.0" ? (configuration.shortForm.target ?? null) : null;
  const musical = (configuration.requiredCapabilities as readonly string[]).includes("music");
  if (musical !== (stated?.musicMood !== undefined)) return null;
  if (!target) return stated ? null : configuration;
  if (configuration.schemaVersion !== "1.3.0" || (stated && !sameTarget(stated, target)))
    return null;
  return {
    ...configuration,
    requiredCapabilities:
      target.musicMood === undefined || musical
        ? configuration.requiredCapabilities
        : [...configuration.requiredCapabilities, "music"],
    shortForm: { ...configuration.shortForm, target },
  };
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
  ...mood(target.musicMood),
  presetSha256: contentHash(presets.find((p) => p.id === target.platform) ?? null),
});
