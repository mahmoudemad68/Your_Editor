/** The transition of `tests/integration/component-plugin.test.mjs`, a folder like `meter-v1`. */
import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color } from "../../props.js";
import { TRANSITION_DURATION } from "../../transition.js";

export default defineComponent({
  name: "wipe",
  version: "1.0.0",
  description: "A line moves to the right and uncovers the new clip.",
  category: "transition",
  props: z.strictObject({ line: color() }),
  duration: TRANSITION_DURATION,
  aspectRatios: ["16:9"],
  requiredFonts: [],
  tags: ["line"],
  preview: { props: { line: "#ffffff" }, atUs: "250000" },
});
