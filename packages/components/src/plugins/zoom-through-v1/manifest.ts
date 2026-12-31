import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { TRANSITION_DURATION } from "../../transition.js";

export default defineComponent({
  name: "zoom-through",
  version: "1.0.0",
  description:
    "The camera moves into the old clip, and the new one comes up from its middle. An energetic jump to the next point.",
  category: "transition",
  props: z.strictObject({}),
  duration: TRANSITION_DURATION,
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["zoom", "motion", "energetic"],
  preview: { props: {}, atUs: "250000" },
});
