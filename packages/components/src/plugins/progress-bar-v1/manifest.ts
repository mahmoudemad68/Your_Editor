import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "progress-bar",
  version: "1.0.0",
  description:
    "A bar across the frame that fills evenly while it is shown, from one percentage to another, with an optional label. Shows how far the video or a list of steps is.",
  category: "progress",
  props: z.strictObject({
    label: displayText(60).optional(),
    fromPercent: z.int().min(0).max(100),
    toPercent: z.int().min(0).max(100),
    textColor: color(),
    accentColor: color(),
    trackColor: color(),
    placement: z.enum(["top", "bottom"]),
    // `auto` follows the label: an Arabic one fills the bar from the right.
    direction: z.enum(["auto", "ltr", "rtl"]),
  }),
  duration: { minimumUs: "500000", maximumUs: "1800000000", defaultUs: "5000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["bar", "steps", "time"],
  preview: {
    props: {
      label: "Step 2 of 3",
      fromPercent: 33,
      toPercent: 66,
      textColor: "#ffffff",
      accentColor: "#ffd166",
      trackColor: "#14213d",
      placement: "bottom",
      direction: "auto",
    },
    atUs: "2500000",
  },
});
