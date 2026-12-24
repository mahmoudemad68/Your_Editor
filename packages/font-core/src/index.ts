/** Font validation and the bundled default fonts (US-406), and glyph coverage (US-407). */
export { BUNDLED_FONTS, readBundledFont } from "./bundled.js";
export type { BundledFont, BundledFontId } from "./bundled.js";
export { readCoverage } from "./coverage.js";
export type { FontCoverage } from "./coverage.js";
export { MissingGlyphs, planFontFaces } from "./font-plan.js";
export type { FontFacePlan, PlannedFont } from "./font-plan.js";
export { FONT_VALIDATOR } from "./validate.js";
export type { ValidatedFont } from "./validate.js";
export { FontValidator, FontValidatorBusy, FontValidatorTimeout } from "./validator.js";
export type { FontSource, FontValidatorLimits } from "./validator.js";
