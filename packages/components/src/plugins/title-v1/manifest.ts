import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "title",
  version: "1.0.0",
  description: "One text in the middle of a colored frame. It covers the video.",
  category: "title",
  props: z.strictObject({
    text: displayText(200),
    color: color(),
    background: color(),
    fontSize: z.int().min(8).max(160),
  }),
  duration: { minimumUs: "1", maximumUs: "1800000000", defaultUs: "3000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: [],
  tags: ["text", "full-frame"],
  preview: {
    props: { text: "EditAgent", color: "#ffffff", background: "#16324f", fontSize: 96 },
    atUs: "0",
  },
});
