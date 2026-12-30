/** The platform presets that agent runs use, so the web app keeps no list of its own. Only the data
 * file is imported: the package entry point would ship its validators to the browser. */
import config from "@editagent/schemas/dist/platform-presets.json";
import type { Language } from "./locale";

export interface PlatformPreset {
  readonly id: string;
  readonly names: readonly string[];
  readonly aspect: "9:16" | "1:1" | "16:9";
  readonly maxDurationUs: string;
  /** Parts of the frame, in thousandths, that the app of the platform covers. */
  readonly safeZonePermille: Readonly<Record<"left" | "right" | "top" | "bottom", number>>;
}
/** ID of a configured preset. */
export type TargetPlatform = string;

export const PLATFORM_PRESETS = config.presets as readonly PlatformPreset[];
export const platformPreset = (id: TargetPlatform): PlatformPreset | undefined =>
  PLATFORM_PRESETS.find((preset) => preset.id === id);
/** The longest video that the platform takes, in seconds. */
export function maximumSeconds(id: TargetPlatform): number | undefined {
  const preset = platformPreset(id);
  return preset && Number(preset.maxDurationUs) / 1_000_000;
}
/** The configured name in this language, or the first one. */
export function platformName(id: TargetPlatform, language: Language): string {
  const names = platformPreset(id)?.names ?? [];
  return (
    (language === "ar" ? names.find((name) => /\p{Script=Arabic}/u.test(name)) : undefined) ??
    names[0] ??
    id
  );
}
