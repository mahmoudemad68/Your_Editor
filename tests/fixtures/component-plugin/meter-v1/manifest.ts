/** The component package of `tests/integration/component-plugin.test.mjs`. The test copies this
 * folder and `wipe-v1` into `packages/components/src/plugins` of a copy of the repository and changes
 * nothing else. */
import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "meter",
  version: "1.0.0",
  description: "A bar at the bottom that fills up while the component is shown, with a label.",
  category: "progress",
  props: z.strictObject({
    label: displayText(40),
    color: color(),
    track: color(),
    heightPermille: z.int().min(50).max(500),
  }),
  duration: { minimumUs: "500000", maximumUs: "60000000", defaultUs: "2000000" },
  aspectRatios: ["16:9", "9:16"],
  requiredFonts: ["montserrat"],
  tags: ["bar"],
  preview: {
    props: { label: "50%", color: "#ff0000", track: "#0000ff", heightPermille: 200 },
    atUs: "1000000",
  },
});
