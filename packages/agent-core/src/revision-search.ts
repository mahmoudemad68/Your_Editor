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
/** Comparable form of a text. Compatibility decomposition splits every accent, vowel mark and hamza
 * from its letter, and they are dropped with the tatweel and the invisible characters. */
export const normalizeSearchText = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}ـ]/gu, "")
    .toLowerCase()
    .replace(/[ٱىیةک]/g, (letter) => LETTERS[letter]!)
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
export const searchTokens = (text: string): string[] =>
  normalizeSearchText(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** A comparable word. `letters` is the same word with its hamza, which the comparison drops. */
interface Token {
  readonly key: string;
  readonly letters: string;
  readonly text: string;
}
function tokensOf(word: string): Token[] {
  const keys = searchTokens(word);
  if (keys.length !== 1) return keys.map((key) => ({ key, letters: key, text: key }));
  const text = word.normalize("NFKC").replace(/[^\p{L}\p{N}\p{M}]/gu, "");
  return [{ key: keys[0]!, letters: text.replace(/[\p{M}ـ]/gu, ""), text }];
}

/** Words that look like an inflection of another word and usually mean something else: "rights" and
 * "right", "الهام" (inspiration, without its hamza) and "هام" (important). They match only
 * themselves. */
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
/** The word and the few bases that it is a safe inflection of. Everything else is another word.
 *
 * - English: a plural, and a verb whose silent "e" gives way to "-ing". So "pricing" and "prices"
 *   share "price", and "caring" never gives "car".
 * - Arabic: the article, alone or after a preposition, and the endings for "our", "her", "their"
 *   and "your". "و" and "ف" go only together with the article, and only from a spoken word. They
 *   are letters of too many words, such as "فكرة" and "وصفة", to take them from the phrase.
 */
function bases({ key, letters }: Token, side: "phrase" | "spoken"): Set<string> {
  const found = new Set([key]),
    add = (base: string, shortest = MIN_BASE) => {
      if (base.length >= shortest) found.add(base);
    };
  if (OWN_MEANING.has(key)) return found;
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

/** Whole sentences inside `part` that hold every word of the phrase, exactly or, with `inflected`,
 * as a safe inflection. Neighbouring ones are one passage. `others` are the other parts of this
 * source that the video plays. `unclear` means that a sentence has no end that could be found, so
 * what belongs to the topic is not known. */
export function topicPassages(
  sentences: readonly Sentence[],
  phrase: string,
  inflected: boolean,
  part?: Span,
  others: readonly Span[] = [],
): { readonly passages: readonly Passage[]; readonly unclear: boolean } {
  const wanted = phrase
      .split(" ")
      .flatMap(tokensOf)
      .map((token) => ({ key: token.key, bases: bases(token, "phrase") })),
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
        .map((s) => ({ ...s, bases: inflected ? [...bases(s, "spoken")] : [s.key] })),
      answers = wanted.map((w) =>
        spoken.filter((s) => s.key === w.key || (inflected && s.bases.some((b) => w.bases.has(b)))),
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
