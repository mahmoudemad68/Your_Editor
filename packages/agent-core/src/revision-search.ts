/** Finds the sentences of a transcript that mention a topic (US-415). English and Arabic, without a
 * dictionary or a model: the same words give the same answer every time. */
import { MAX_SENTENCE_US, SENTENCE_END, SENTENCE_PAUSE_US } from "@editagent/domain";

export interface SpokenWord {
  readonly text: string;
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface Passage {
  readonly startUs: bigint;
  readonly endUs: bigint;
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

const MIN_STEM = 3;
/** The token and the bases that it can be an inflection of: "pricing" and "prices" share "price",
 * and "والأسعار" and "أسعارنا" share "اسعار". */
function forms(token: string): Set<string> {
  const found = new Set([token]),
    add = (base: string) => {
      if (base.length >= MIN_STEM) found.add(base);
    };
  if (/^[a-z]+$/.test(token)) {
    if (/[^s]s$/.test(token)) add(token.slice(0, -1));
    if (/(?:s|x|z|ch|sh)es$/.test(token)) add(token.slice(0, -2));
    if (/ies$/.test(token)) add(token.slice(0, -3) + "y");
    const verb = /^(.{2,}?)(?:ing|ed)$/.exec(token)?.[1];
    if (verb && /[aeiouy]/.test(verb)) {
      add(verb);
      add(verb + "e");
      if (/([^aeiou])\1$/.test(verb)) add(verb.slice(0, -1));
    }
  } else if (/^\p{Script=Arabic}+$/u.test(token)) {
    const bare = [token, token.replace(/^[وف]?(?:[بك]?ال|لل)/u, ""), token.replace(/^[وف]/u, "")];
    for (const base of bare)
      if (base.length >= MIN_STEM) {
        add(base);
        add(base.replace(/(?:نا|ها|هم|كم)$/u, ""));
      }
  }
  return found;
}
const matches = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((f) => b.has(f));

/** True when the phrase is a run of whole words of the text. */
export function quotes(text: string, phrase: string): boolean {
  const all = searchTokens(text),
    wanted = searchTokens(phrase);
  return (
    wanted.length > 0 && all.some((_, at) => wanted.every((token, i) => all[at + i] === token))
  );
}

/** Whole sentences that hold every word of the phrase. Neighbouring ones are one passage. `unclear`
 * means that a sentence has no end that could be found, so what belongs to the topic is not known. */
export function topicPassages(
  words: readonly SpokenWord[],
  phrase: string,
): { readonly passages: readonly Passage[]; readonly unclear: boolean } {
  const wanted = searchTokens(phrase).map(forms),
    passages: Passage[] = [];
  let unclear = false,
    previous = false;
  for (let from = 0, i = 0; i < words.length; i++) {
    const next = words[i + 1];
    if (
      next &&
      !SENTENCE_END.test(words[i]!.text.trim()) &&
      next.startUs - words[i]!.endUs < SENTENCE_PAUSE_US
    )
      continue;
    const sentence = words.slice(from, i + 1),
      spoken = sentence.flatMap((w) => searchTokens(w.text)).map(forms),
      found = wanted.length > 0 && wanted.every((w) => spoken.some((s) => matches(w, s)));
    if (found) {
      const startUs = sentence[0]!.startUs,
        endUs = words[i]!.endUs;
      if (endUs - startUs > MAX_SENTENCE_US) unclear = true;
      if (previous) passages.push({ startUs: passages.pop()!.startUs, endUs });
      else passages.push({ startUs, endUs });
    }
    previous = found;
    from = i + 1;
  }
  return { passages, unclear };
}
