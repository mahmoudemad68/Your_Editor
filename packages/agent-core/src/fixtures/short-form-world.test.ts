/** Short-form runs (US-308) on the harness of `loop-world.test.ts`. */
import type { LoopConfigurationV1_3, PlatformPreset, ShortFormReading } from "@editagent/schemas";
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
export interface Change {
  readonly reading?: Partial<ShortFormReading> | ((call: number) => unknown);
  readonly config?: Partial<LoopConfigurationV1_3>;
  readonly presets?: readonly PlatformPreset[];
  readonly tools?: readonly string[];
}
export const shortForm = (
  { reading = {}, config, presets, tools }: Change = {},
  options: Options = {},
  saved = persisted(),
) =>
  world(
    {
      size: { width: 1920, height: 1080 },
      ...options,
      shortForm: {
        config: { ...shortFormConfiguration, ...config },
        reading: typeof reading === "function" ? reading : () => ({ ...reel, ...reading }),
        ...(presets ? { presets } : {}),
        ...(tools ? { tools } : {}),
      },
    },
    saved,
  );
