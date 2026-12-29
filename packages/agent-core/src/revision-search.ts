/** Finds the sentences of a transcript that mention a topic (US-415). English and Arabic, without a
 * dictionary or a model: the same words give the same answer every time. */
import { MAX_SENTENCE_US, SENTENCE_END, SENTENCE_PAUSE_US } from "@editagent/domain";

export interface SpokenWord {
  readonly text: string;
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface Span {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface Passage extends Span {
  /** Words of the transcript that answer the phrase, as they are written there. */
  readonly said: readonly { readonly text: string; readonly exact: boolean }[];
  /** A sentence of the passage goes on in another part of the video. */
  readonly divided: boolean;
}
/** Letters that Arabic writers use for each other, and the forms of Persian keyboards. */
const LETTERS: Readonly<Record<string, string>> = {
  ٱ: "ا",
  ى: "ي",
  ی: "ي",
  ة: "ه",
  ک: "ك",
};
/** Compatibility decomposition splits every accent, vowel mark and hamza from its letter, and they
 * are dropped with the tatweel and the invisible characters. */
const withoutMarks = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}ـ]/gu, "")
    .toLowerCase()
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
const oneLetter = (text: string): string => text.replace(/[ٱىیةک]/g, (letter) => LETTERS[letter]!);
/** Comparable form of a text. */
export const normalizeSearchText = (text: string): string => oneLetter(withoutMarks(text));
/** "علي" (the name Ali) and "على" (on), alone or after a prefix. Only the last letter tells them
 * apart, so these words keep it as it is written. */
const ALI_OR_ON = /^[وف]?(?:[بك]?ال|لل|[بكل])?علي$/;
/** A sign that belongs to the word around it, so that "Don" is no part of "don't" and "500" none of
 * "2,500": an apostrophe, except beside an Arabic letter, where it is a quotation mark, and between
 * digits a decimal, thousands, time, date or fraction sign. */
const JOINT =
  "(?<=[\\p{L}\\p{N}\\p{M}])(?<!\\p{Script=Arabic})['’](?=[\\p{L}\\p{N}])(?!\\p{Script=Arabic})" +
  "|(?<=\\p{N})[.,:/٫٬،](?=\\p{N})";
const WORD = new RegExp(`(?:[\\p{L}\\p{N}]|${JOINT})+`, "gu");
const BETWEEN_WORDS = new RegExp(`(?!${JOINT})[^\\p{L}\\p{N}\\p{M}]`, "gu");
/** The text with one sign for each of these. Other signs that are typed as an apostrophe go before
 * the decomposition, which would make a space of some. ".5" is "0.5", and not "5". */
const withJoints = (text: string): string =>
  text
    .replace(/[‘‛ʼʹ′´`]/g, "'")
    .normalize("NFKC")
    .replace(/⁄/g, "/")
    .replace(/(?<![\p{L}\p{N}\p{M}.٫])[.٫](?=\p{N})/gu, "0.");
/** The comparable words of a text, for a request and a transcript alike. */
export const searchTokens = (text: string): string[] =>
  (withoutMarks(withJoints(text)).match(WORD) ?? []).map((word) => {
    const key = oneLetter(word).replace(/’/g, "'").replace(/[٬،]/g, ",").replace(/٫/g, ".");
    return ALI_OR_ON.test(key) ? key.slice(0, -1) + word.at(-1)! : key;
  });

/** A comparable word. `letters` is the same word with its hamza, which the comparison drops. */
interface Token {
  readonly key: string;
  readonly letters: string;
  readonly text: string;
}
function tokensOf(word: string): Token[] {
  const keys = searchTokens(word);
  if (keys.length !== 1) return keys.map((key) => ({ key, letters: key, text: key }));
  const text = withJoints(word)
    .replace(/\p{Cf}/gu, "")
    .replace(BETWEEN_WORDS, "");
  return [{ key: keys[0]!, letters: text.replace(/[\p{M}ـ]/gu, ""), text }];
}

/** How a spoken word may answer a word of the phrase.
 *
 * - `exact`: it is the same comparable word.
 * - `permitted`: also a pair of `PERMITTED`. Only these two may lead to a cut.
 * - `possible`: also a word with the same base. "Orders" may be the topic, or a part of "in order
 *   to", so such a place is a reason to ask and never a reason to cut. */
export type Match = "exact" | "permitted" | "possible";
/** The inflections that a cut may rest on: a word of the phrase, and the spoken words that also
 * answer it. Nothing is derived from a pair. It does not count in reverse, for a third word, or
 * for another word with the same ending. Add a pair only when a documented request needs it, and
 * only when the spoken word has no other everyday meaning.
 *
 * - "pricing" finds "prices": the documented request "Remove the part where I talk about pricing".
 * - "أسعار" (prices) finds "الأسعار" (the prices): the same request in Arabic. */
const PERMITTED: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  [
    ["pricing", "prices"],
    ["أسعار", "الأسعار"],
  ].map(([wanted, spoken]) => [
    normalizeSearchText(wanted!),
    new Set([normalizeSearchText(spoken!)]),
  ]),
);

/** Words that look like an inflection of another word and usually mean something else: "rights" and
 * "right", "الهام" (inspiration, without its hamza) and "هام" (important). They are no possible
 * match for each other. */
const OWN_MEANING = new Set(
  (
    "blacks briefs canvas contents currents customs damages extras finals glasses greens grounds " +
    "housing leaves lights manners minutes others overalls patients premises presents quarters " +
    "remains rights savings seconds shorts sounds spirits states sweets thirds thoughts " +
    "tights watches whites البوم الحان العاب الماس المانيا الهام الوان اليوم"
  ).split(" "),
);
/** Shorter words are too often another word: "goods" and "good", "means" and "mean". */
const MIN_BASE = 5;
/** Most Arabic nouns have three letters, and "ال" alone is a clear sign. */
const MIN_ARTICLE_BASE = 3;
/** The word and the few bases that it is likely an inflection of. A shared base makes a `possible`
 * match and no more: no spelling rule can tell "order" from "in order to".
 *
 * - English: a plural, and a verb whose silent "e" gives way to "-ing". So "pricing" and "prices"
 *   share "price", and "caring" never gives "car".
 * - Arabic: the article, alone or after a preposition, and the endings for "our", "her", "their"
 *   and "your". "و" and "ف" go only together with the article, and only from a spoken word. They
 *   are letters of too many words, such as "فكرة" and "وصفة", to take them from the phrase.
 * - An English word before "'s", "'ll" and the like. "Sara's" may be about Sara, but "let's" and
 *   "here's" are written the same way. "Don't" is not "Don" with an ending.
 */
function bases({ key, letters }: Token, side: "phrase" | "spoken"): Set<string> {
  const found = new Set([key]),
    add = (base: string, shortest = MIN_BASE) => {
      if (base.length >= shortest) found.add(base);
    };
  if (OWN_MEANING.has(key)) return found;
  add(key.replace(/'(?:s|d|m|ll|re|ve)$/, ""), 1);
  if (/^[a-z]+$/.test(key)) {
    if (/(?:ss|x|zz|ch|sh)es$/.test(key)) add(key.slice(0, -2));
    // "economics" is not several of "economic".
    else if (/[^s]s$/.test(key) && !key.endsWith("ics")) add(key.slice(0, -1));
    if (key.endsWith("ies")) add(key.slice(0, -3) + "y");
    if (key.endsWith("ing")) add(key.slice(0, -3) + "e");
  } else if (/^\p{Script=Arabic}+$/u.test(key)) {
    // A written hamza shows that "إلهام" has no article.
    const article = (
      side === "spoken" ? /^(?:[وف]?[بك]?[اٱ]ل|[وف]?لل)/ : /^(?:[بك]?[اٱ]ل|لل)/
    ).exec(letters)?.[0];
    if (article)
      add(key.slice(article.length), /^[اٱ]/.test(article) ? MIN_ARTICLE_BASE : MIN_BASE);
    else add(key.replace(/(?:نا|ها|هم|كم)$/, ""));
  }
  return found;
}

/** True when the phrase is a run of whole words of the text. */
export function quotes(text: string, phrase: string): boolean {
  const all = searchTokens(text),
    wanted = searchTokens(phrase);
  return (
    wanted.length > 0 && all.some((_, at) => wanted.every((token, i) => all[at + i] === token))
  );
}

interface Sentence {
  readonly words: readonly (Span & { readonly tokens: readonly Token[] })[];
}
/** The sentences of a whole source, for every search in it. */
export function sentencesOf(words: readonly SpokenWord[]): Sentence[] {
  const sentences: Sentence[] = [];
  for (let from = 0, i = 0; i < words.length; i++) {
    const next = words[i + 1];
    if (
      next &&
      !SENTENCE_END.test(words[i]!.text.trim()) &&
      next.startUs - words[i]!.endUs < SENTENCE_PAUSE_US
    )
      continue;
    sentences.push({
      words: words
        .slice(from, i + 1)
        .map(({ text, startUs, endUs }) => ({ startUs, endUs, tokens: tokensOf(text) })),
    });
    from = i + 1;
  }
  return sentences;
}

/** Whole sentences inside `part` that hold every word of the phrase, each one as `match` allows.
 * Neighbouring ones are one passage. `others` are the other parts of this source that the video
 * plays. `unclear` means that a sentence has no end that could be found, so what belongs to the
 * topic is not known. */
export function topicPassages(
  sentences: readonly Sentence[],
  phrase: string,
  match: Match,
  part?: Span,
  others: readonly Span[] = [],
): { readonly passages: readonly Passage[]; readonly unclear: boolean } {
  const wanted = phrase
      .split(" ")
      .flatMap(tokensOf)
      .map((token) => ({
        key: token.key,
        permitted: PERMITTED.get(token.key),
        bases: bases(token, "phrase"),
      })),
    passages: Passage[] = [],
    inside = (w: Span) => !part || (w.startUs >= part.startUs && w.endUs <= part.endUs),
    elsewhere = (w: Span) => others.some((o) => w.startUs < o.endUs && w.endUs > o.startUs);
  let unclear = false,
    previous = false;
  for (const { words } of sentences) {
    const here = words.filter(inside);
    if (!wanted.length || !here.length) {
      previous = false;
      continue;
    }
    const rest =
        here.length === words.length ? [] : words.filter((w) => !inside(w) && elsewhere(w)),
      spoken = [...here, ...rest]
        .flatMap((w) => w.tokens)
        .map((s) => ({ ...s, bases: match === "possible" ? [...bases(s, "spoken")] : [] })),
      answers = wanted.map((w) =>
        spoken.filter(
          (s) =>
            s.key === w.key ||
            (match !== "exact" && w.permitted?.has(s.key)) ||
            s.bases.some((b) => w.bases.has(b)),
        ),
      ),
      found = answers.every((a) => a.length > 0);
    if (found) {
      const { startUs } = here[0]!,
        { endUs } = here.at(-1)!,
        joined = previous ? passages.pop() : undefined;
      if (endUs - startUs > MAX_SENTENCE_US) unclear = true;
      passages.push({
        startUs: joined?.startUs ?? startUs,
        endUs,
        said: [
          ...(joined?.said ?? []),
          ...answers.flatMap((a, n) =>
            a.map(({ key, text }) => ({ text, exact: key === wanted[n]!.key })),
          ),
        ],
        divided: rest.length > 0 || (joined?.divided ?? false),
      });
    }
    previous = found;
  }
  return { passages, unclear };
}
