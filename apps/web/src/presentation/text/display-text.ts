/**
 * Display-only cleanup for untrusted inline text: project names, filenames and other identifiers
 * that users or uploads supply (QA-UIB4R-2, Technical Advisor UI-A1 "Direction-safe display").
 *
 * - Strips the 12 Unicode `Bidi_Control` characters: U+202A–U+202E (embeddings and overrides),
 *   U+2066–U+2069 (isolates), U+200E/U+200F (LRM/RLM) and U+061C (ALM). A name could otherwise
 *   close the application's own isolate early (its own PDI) and override the surrounding
 *   translated sentence (RLO).
 * - Maps line and paragraph separators to one space: these are single-line labels, and bidi
 *   isolation ends at a paragraph boundary.
 * - Keeps everything else: Arabic letters, diacritics, tatweel, digits, punctuation, emoji and the
 *   joiners ZWNJ (U+200C) and ZWJ (U+200D). It is idempotent.
 *
 * Use the result only for display. Keep the raw value for input values, requests, storage,
 * comparisons, keys and file operations; different raw names can display the same way.
 * Do not apply it to translated sentences, formatter output, captions or transcripts.
 */

/** The Unicode Bidi_Control set (PropList.txt), as escapes so the source stays readable. */
export const BIDI_CONTROL_CHARACTERS: readonly string[] = Object.freeze([
  "\u061C",
  "\u200E",
  "\u200F",
  "\u202A",
  "\u202B",
  "\u202C",
  "\u202D",
  "\u202E",
  "\u2066",
  "\u2067",
  "\u2068",
  "\u2069",
]);

const INVISIBLE_NAME_CHARACTERS = /[\p{Default_Ignorable_Code_Point}\s]/gu;
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** Bidi paragraph separators (class B), LINE SEPARATOR, and the other JS line terminators. */
// Matching these separator control characters is the purpose of this pattern.
// eslint-disable-next-line no-control-regex
const LINE_BREAKS = /[\n\r\u000B\u000C\u001C-\u001E\u0085\u2028\u2029]+/g;

export const FIRST_STRONG_ISOLATE = "\u2068";
export const POP_DIRECTIONAL_ISOLATE = "\u2069";

/** The display form of one untrusted single-line fragment. */
export function displayText(value: string): string {
  return value.replace(BIDI_CONTROLS, "").replace(LINE_BREAKS, " ");
}

/**
 * The display form, or `fallback` when nothing visible is left (for example a name made only of
 * bidi controls, spaces or zero-width characters), so a control or heading always has a name.
 */
export function displayTextOr(value: string, fallback: string): string {
  const shown = displayText(value);
  return shown.replace(INVISIBLE_NAME_CHARACTERS, "") === "" ? fallback : shown;
}

/**
 * For string-only sinks (accessible names, titles, confirmations, status text): the cleaned
 * fragment enclosed once in the application's own FSI … PDI, so it cannot reorder the
 * translated sentence around it. In the DOM, render `displayText()` inside `<bdi dir="auto">`.
 */
export function isolateText(value: string): string {
  return `${FIRST_STRONG_ISOLATE}${displayText(value)}${POP_DIRECTIONAL_ISOLATE}`;
}
