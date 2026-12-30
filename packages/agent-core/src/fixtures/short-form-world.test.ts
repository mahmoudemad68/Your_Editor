/** Short-form runs (US-308) on the harness of `loop-world.test.ts`. */
import {
  platformPresets,
  type LoopConfigurationV1_3,
  type PlatformPreset,
  type ShortFormReading,
} from "@editagent/schemas";
import { configuration, persisted, world, type Options } from "./loop-world.test.js";

export const shortFormConfiguration: LoopConfigurationV1_3 = {
  schemaVersion: "1.3.0",
  creator: {
    request: "Make a 45-second Reel with the best pricing advice",
    preferences: "",
    creativity: "balanced",
  },
  requiredCapabilities: ["highlights", "remove_ranges", "reframe", "timed_captions", "render"],
  analysisRequirement: "transcript",
  shortForm: { audience: "owners of small food shops" },
  limits: { ...configuration.limits, maxIterations: 8, maxTools: 4 },
};
export const reel: ShortFormReading = {
  platform: "reels",
  durationSeconds: 45,
  captions: true,
  framing: "fill",
};
/** A creator who asks for exactly what a reading says. The loop compares the two. */
export const requestFor = (
  { platform, durationSeconds }: Pick<ShortFormReading, "platform" | "durationSeconds">,
  presets: readonly PlatformPreset[] = platformPresets,
) =>
  platform === reel.platform && durationSeconds === reel.durationSeconds
    ? shortFormConfiguration.creator.request
    : `Make a ${durationSeconds === null ? "" : `${durationSeconds}-second `}${
        presets.find((p) => p.id === platform)?.names[0] ?? "video"
      } with the best pricing advice`;
export interface Change {
  /** By default the request asks for the `reading`, or for a 45-second Reel when that is a function. */
  readonly request?: string;
  readonly reading?: Partial<ShortFormReading> | ((call: number) => unknown);
  readonly config?: Partial<LoopConfigurationV1_3>;
  readonly presets?: readonly PlatformPreset[];
  readonly tools?: readonly string[];
}
export const shortForm = (
  { request, reading = {}, config, presets, tools }: Change = {},
  options: Options = {},
  saved = persisted(),
) =>
  world(
    {
      size: { width: 1920, height: 1080 },
      ...options,
      shortForm: {
        config: {
          ...shortFormConfiguration,
          ...config,
          creator: config?.creator ?? {
            ...shortFormConfiguration.creator,
            request:
              request ??
              requestFor({ ...reel, ...(typeof reading === "function" ? {} : reading) }, presets),
          },
        },
        reading: typeof reading === "function" ? reading : () => ({ ...reel, ...reading }),
        ...(presets ? { presets } : {}),
        ...(tools ? { tools } : {}),
      },
    },
    saved,
  );
