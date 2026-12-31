/** Short-form runs (US-308) on the harness of `loop-world.test.ts`. */
import type {
  LoopConfigurationV1_3,
  PlatformPreset,
  RunMusicMood,
  RunTarget,
  ShortFormReading,
} from "@editagent/schemas";
import { configuration, persisted, world, type Options } from "./loop-world.test.js";

/** As a caller states it. `shortForm` adds the target, as the admission of a run does. */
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
/** The fields of a creator who asks for exactly what a reading says. */
export const targetOf = ({
  platform,
  durationSeconds,
}: Pick<ShortFormReading, "platform" | "durationSeconds">): RunTarget => ({
  platform,
  durationUs: `${durationSeconds}000000`,
});
export interface Change {
  readonly request?: string;
  /** By default the one of the `reading`, or a 45-second Reel when that is a function. Null for a run
   * whose creator set neither field. */
  readonly target?: RunTarget | null;
  readonly reading?: Partial<ShortFormReading> | ((call: number) => unknown);
  readonly config?: Partial<LoopConfigurationV1_3>;
  /** The music that the creator asked for. */
  readonly musicMood?: RunMusicMood;
  /** The creator asked for B-roll. */
  readonly broll?: true;
  readonly presets?: readonly PlatformPreset[];
  readonly tools?: readonly string[];
}
export const shortForm = (
  { request, target, reading = {}, config, presets, tools, musicMood, broll }: Change = {},
  options: Options = {},
  saved = persisted(),
) => {
  const asked =
      target === undefined
        ? targetOf({ ...reel, ...(typeof reading === "function" ? {} : reading) })
        : target,
    fields = asked && {
      ...asked,
      ...(musicMood ? { musicMood } : {}),
      ...(broll ? { broll } : {}),
    },
    { requiredCapabilities } = { ...shortFormConfiguration, ...config };
  return world(
    {
      size: { width: 1920, height: 1080 },
      ...options,
      shortForm: {
        config: {
          ...shortFormConfiguration,
          ...config,
          // As the admission does.
          requiredCapabilities: [
            ...requiredCapabilities,
            ...(musicMood ? (["music"] as const) : []),
            ...(broll ? (["broll"] as const) : []),
          ],
          creator: config?.creator ?? {
            ...shortFormConfiguration.creator,
            ...(request === undefined ? {} : { request }),
          },
          shortForm: {
            ...(config?.shortForm ?? shortFormConfiguration.shortForm),
            ...(fields ? { target: fields } : {}),
          },
        },
        reading: typeof reading === "function" ? reading : () => ({ ...reel, ...reading }),
        ...(presets ? { presets } : {}),
        ...(tools ? { tools } : {}),
      },
    },
    saved,
  );
};
