import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "callout",
  version: "1.0.0",
  description:
    "Points at one place of the picture with a short text. The arrow points at the place; the box is drawn around it. The place is given in thousandths of the frame, from its left and its top.",
  category: "callout",
  props: z.strictObject({
    shape: z.enum(["arrow", "box"]),
    text: displayText(80),
    xPermille: z.int().min(100).max(900),
    yPermille: z.int().min(100).max(900),
    // Only the box has a size. Without one it takes three tenths of the frame.
    boxWidthPermille: z.int().min(50).max(900).optional(),
    boxHeightPermille: z.int().min(50).max(500).optional(),
    textColor: color(),
    accentColor: color(),
    backgroundColor: color(),
  }),
  duration: { minimumUs: "500000", maximumUs: "60000000", defaultUs: "3000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["arrow", "box", "pointer", "annotation"],
  preview: {
    props: {
      shape: "arrow",
      text: "Tap here to start",
      xPermille: 640,
      yPermille: 640,
      textColor: "#14213d",
      accentColor: "#ffd166",
      backgroundColor: "#ffffff",
    },
    atUs: "1500000",
  },
});
