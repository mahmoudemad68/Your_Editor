import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { TRANSITION_DURATION } from "../../transition.js";

export default defineComponent({
  name: "crossfade",
  version: "1.0.0",
  description: "The old clip fades into the new one. A calm change of place, time or subject.",
  category: "transition",
  props: z.strictObject({}),
  duration: TRANSITION_DURATION,
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["dissolve", "soft"],
  preview: { props: {}, atUs: "250000" },
});
