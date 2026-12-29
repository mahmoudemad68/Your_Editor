/** Characters that a reader does not see but a program and a model do. Tag characters can spell a
 * whole instruction this way, and zero-width characters, variation selectors and fillers can encode
 * one. Text for a model must not hold them, and a person must not be able to store them for others.
 *
 * Unicode lists them as `Default_Ignorable_Code_Point`. It has the tags, the direction controls, the
 * zero-width characters, the soft hyphen, the variation selectors and the blank Hangul letters. The
 * three annotation marks are added. The Arabic number and verse signs are visible, so they stay. */
const NEVER =
  /(?![\ufe0e\ufe0f\u061c\u200c-\u200f])\p{Default_Ignorable_Code_Point}|[\ufff9-\ufffb]/gu;
/** These have a use in ordinary text, so they are hidden only outside of it. None of them can
 * follow another one of its kind, so a run of them, which could spell a message, is never kept. */
const OUT_OF_PLACE = [
  // U+FE0E and U+FE0F choose the look of the emoji or keycap before them.
  /(?<!\p{Extended_Pictographic}|[0-9#*](?=\ufe0f\u20e3))[\ufe0e\ufe0f]/gu,
  // U+200C and U+200D, one after a letter that is not Latin and its vowel marks. Persian and Urdu
  // words need the first ("می\u200cروم"), Arabic abbreviations the second ("هـ\u200d"), and Indic scripts
  // both. No Latin word needs one. U+200D also joins the parts of an emoji.
  /(?<![^\P{L}\p{Script=Latin}]\p{M}{0,4})(?<!\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?(?=\u200d\p{Extended_Pictographic}))[\u200c\u200d]/gu,
  // One Arabic, right-to-left or left-to-right mark. Keyboards and editors add them beside numbers
  // and punctuation. Unlike an embedding or an override, they do not reorder letters.
  /(?<=[\u061c\u200c-\u200f])[\u061c\u200e\u200f]/gu,
];

/** The text as a reader sees it. */
export const withoutHiddenText = (value: string): string =>
  // The order matters: what a pattern takes out can bring two marks together, which come last.
  [NEVER, ...OUT_OF_PLACE].reduce((text, pattern) => text.replace(pattern, ""), value);
export const hasHiddenText = (value: string): boolean => withoutHiddenText(value) !== value;
