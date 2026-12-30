/** QA-PRELLM-R3-3: a quotation in a request is what the video is about, or a title in it. What stands
 * between the marks therefore asks for nothing. Only the copy that is searched for a platform and a
 * length loses it. The stored request and the text that a model reads keep every character. */

/** The closing marks of each opening one. German quotations close with the English opening mark. */
const CLOSES: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  "“": "”",
  "„": "“”",
  "«": "»",
  "‹": "›",
  "‘": "’",
};
/** An apostrophe at the start of a word: "'90s", "class of '20", "'n'", "'til". */
const ELISION =
  /^['‘](?:[0-9]{2}s|[0-9]{2}(?![0-9]| ?-? ?(?:s|m|ث|د))|n|em|til|cause|tis|twas|round|bout)(?![\p{L}\p{N}])/iu;
const WORD = /[\p{L}\p{N}]/u;
/** These also stand inside or around words, so their place has to show what they are. */
const AMBIGUOUS = /["'‘’]/;
/** An Arabic word of one letter is written together with what follows it: ب"...". */
const JOINED = /(?:^|[^\p{L}\p{N}])[وفبلك]$/u;

/** Where a quotation starts, and the place after its closing mark. */
type Span = readonly [start: number, end: number];
/** The balanced quotations of a text, outermost only. A straight or single mark opens only at the
 * start of a word and closes only at its end, so an apostrophe or the sign for inches is neither. A mark after a backslash
 * is a character of its quotation. An opening mark without its closing one is skipped, and the text
 * after it stays visible: hiding too little asks the creator once more, and hiding too much would drop
 * what the creator wants. */
function quotations(text: string): Span[] {
  const spans: Span[] = [],
    open: { readonly mark: string; readonly at: number }[] = [];
  let backslashes = 0;
  for (let i = 0; i < text.length; i++) {
    const mark = text[i]!;
    if (mark === "\\") {
      backslashes++;
      continue;
    }
    const escaped = backslashes % 2 === 1;
    backslashes = 0;
    if (escaped) continue;
    const before = text[i - 1] ?? " ",
      after = text[i + 1] ?? " ",
      rest = text.slice(i + 1),
      single = mark === "'" || mark === "’",
      ends = !AMBIGUOUS.test(mark) || (/\S/.test(before) && !WORD.test(after)),
      starts =
        !AMBIGUOUS.test(mark) ||
        (/\S/.test(after) &&
          (!WORD.test(before) || JOINED.test(text.slice(Math.max(0, i - 2), i))) &&
          !ELISION.test(text.slice(i, i + 12))),
      match = open.map((o) => ends && CLOSES[o.mark]!.includes(mark)).lastIndexOf(true);
    if (match >= 0) {
      const { at } = open[match]!;
      // Whatever was opened inside and not closed is no quotation.
      open.length = match;
      // "my customers' shop" can end a quotation or a word. When both are possible, nothing is hidden.
      if (
        single &&
        /s/i.test(before) &&
        /^ \p{L}/u.test(rest) &&
        (/\S['’](?![\p{L}\p{N}])/u.test(rest) || /[.!?\n]/.test(text.slice(at, i)))
      )
        continue;
      while (spans.length && spans.at(-1)![0] > at) spans.pop();
      spans.push([at, i + 1]);
    } else if (starts && CLOSES[mark] !== undefined) {
      // A straight mark cannot open twice, so the first of the two was never closed.
      const same = open.findIndex((o) => o.mark === mark && CLOSES[mark] === mark);
      if (same >= 0) open.splice(same, 1);
      open.push({ mark, at: i });
    }
  }
  return spans;
}
/** The text with each quotation replaced. The replacement stands between spaces, so the words around
 * it are never joined to a new one. */
export function withoutQuotations(text: string, replace: (quoted: string) => string): string {
  let result = "",
    from = 0;
  for (const [start, end] of quotations(text)) {
    result += `${text.slice(from, start)} ${replace(text.slice(start + 1, end - 1))} `;
    from = end;
  }
  return result + text.slice(from);
}
