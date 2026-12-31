import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "keyword-pop",
  version: "1.0.0",
  description:
    "One keyword or a very short phrase on a colored label that pops up over the video, to stress a word at the moment it is said.",
  category: "text",
  props: z.strictObject({
    text: displayText(40),
    textColor: color(),
    backgroundColor: color(),
    placement: z.enum(["top", "middle", "bottom"]),
  }),
  duration: { minimumUs: "300000", maximumUs: "10000000", defaultUs: "1500000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["text", "keyword", "emphasis"],
  preview: {
    props: {
      text: "Focus",
      textColor: "#14213d",
      backgroundColor: "#ffd166",
      placement: "middle",
    },
    atUs: "700000",
  },
});
