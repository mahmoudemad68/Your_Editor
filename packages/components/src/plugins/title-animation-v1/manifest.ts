import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "title-animation",
  version: "1.0.0",
  description:
    "An opening or chapter title in the middle of the frame: the title rises into view, a line grows under it and an optional subtitle follows. The backdrop can cover the video or let it show through.",
  category: "title",
  props: z.strictObject({
    title: displayText(80),
    subtitle: displayText(120).optional(),
    textColor: color(),
    accentColor: color(),
    backgroundColor: color(),
    // 0 shows the video, 100 covers it.
    backdropPercent: z.int().min(0).max(100),
  }),
  duration: { minimumUs: "1000000", maximumUs: "30000000", defaultUs: "3000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["title", "opening", "chapter"],
  preview: {
    props: {
      title: "Make time for deep work",
      subtitle: "A short guide in three steps",
      textColor: "#ffffff",
      accentColor: "#ffd166",
      backgroundColor: "#14213d",
      backdropPercent: 100,
    },
    atUs: "1500000",
  },
});
