import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "animated-text",
  version: "1.0.0",
  description:
    "A sentence over the video that arrives word by word. Each word comes in the accent color and settles into the text color.",
  category: "text",
  props: z.strictObject({
    text: displayText(160),
    textColor: color(),
    accentColor: color(),
    placement: z.enum(["top", "middle", "bottom"]),
  }),
  duration: { minimumUs: "500000", maximumUs: "60000000", defaultUs: "3000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["text", "sentence", "words"],
  preview: {
    props: {
      text: "Three habits that changed how I work",
      textColor: "#ffffff",
      accentColor: "#ffd166",
      placement: "middle",
    },
    atUs: "1500000",
  },
});
