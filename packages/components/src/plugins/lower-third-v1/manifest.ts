import { z } from "zod";
import { defineComponent } from "../../manifest.js";
import { color, displayText } from "../../props.js";

export default defineComponent({
  name: "lower-third",
  version: "1.0.0",
  description:
    "A name with an optional second line, such as a role, on a panel in the lower part of the frame. Introduces a person or a place.",
  category: "lower_third",
  props: z.strictObject({
    name: displayText(60),
    detail: displayText(80).optional(),
    textColor: color(),
    accentColor: color(),
    backgroundColor: color(),
    // `start` is the left side for an English name and the right side for an Arabic one.
    side: z.enum(["start", "end"]),
  }),
  duration: { minimumUs: "1000000", maximumUs: "60000000", defaultUs: "4000000" },
  aspectRatios: ["16:9", "9:16", "1:1"],
  requiredFonts: ["montserrat", "cairo"],
  tags: ["name", "speaker", "introduction"],
  preview: {
    props: {
      name: "Salma Hassan",
      detail: "Product designer",
      textColor: "#ffffff",
      accentColor: "#ffd166",
      backgroundColor: "#14213d",
      side: "start",
    },
    atUs: "2000000",
  },
});
