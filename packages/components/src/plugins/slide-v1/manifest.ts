import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { TRANSITION_DURATION } from "../../transition.js";

export default defineComponent({
  name: "slide",
  version: "1.0.0",
  description:
    "The new clip pushes the old one out of the frame. Both move in the direction of the prop.",
  category: "transition",
  props: z.strictObject({ direction: z.enum(["left", "right", "up", "down"]) }),
  duration: TRANSITION_DURATION,
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["push", "motion"],
  preview: { props: { direction: "left" }, atUs: "250000" },
});
