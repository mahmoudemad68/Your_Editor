import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { TRANSITION_DURATION } from "../../transition.js";

export default defineComponent({
  name: "dip",
  version: "1.0.0",
  description:
    "The old clip fades to black or white, and the new one comes out of it. Black closes a chapter, white marks a memory or a flash.",
  category: "transition",
  props: z.strictObject({ color: z.enum(["black", "white"]) }),
  duration: TRANSITION_DURATION,
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["fade", "chapter"],
  preview: { props: { color: "black" }, atUs: "150000" },
});
