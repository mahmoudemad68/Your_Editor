import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color } from "../../props.js";

export default defineComponent({
  name: "solid",
  version: "1.0.0",
  description: "One color over the whole frame.",
  category: "background",
  props: z.strictObject({ color: color() }),
  duration: { minimumUs: "1", maximumUs: "1800000000", defaultUs: "3000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["color", "full-frame"],
  preview: { props: { color: "#16324f" }, atUs: "0" },
});
