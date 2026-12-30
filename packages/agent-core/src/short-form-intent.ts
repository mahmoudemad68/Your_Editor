/** QA-PRELLM-R2-2: what the creator's own words say about the platform and the length, without a
 * model. Two readings of a model can only disagree. This is the evidence that says which one is wrong.
 *
 * It is a closed grammar for English and Arabic, and no language understanding. A value is `explicit`
 * only when the text states it once, in one of the forms below. `none` needs a request that the
 * grammar recognizes and that has no word for a time, a length or an amount. Everything else is
 * `unknown`: a form that is not listed, two values, a range, a limit such as "up to", or a unit with
 * two meanings. An unknown value proves nothing, so nobody may act on it.
 *
 * The result depends on the text and the presets alone, so a restarted run reads the same. A change
 * of the grammar can stop a run that is in progress, and it never changes a stored plan. */
import { withoutHiddenText } from "@editagent/domain";
import type { PlatformPreset, ShortFormReading } from "@editagent/schemas";
import { creatorText } from "./context.js";

export type Stated<T> =
  | { readonly kind: "explicit"; readonly value: T }
  | { readonly kind: "none" }
  | { readonly kind: "unknown" };
export interface ShortFormIntent {
  /** Never `none`: a request without a platform is one that the presets do not serve. */
  readonly platform: Exclude<Stated<string>, { kind: "none" }>;
  readonly durationSeconds: Stated<number>;
}
type Creator = Parameters<typeof creatorText>[0];
const UNKNOWN = { kind: "unknown" } as const;
/** Above it the refusal has no field that is wide enough. */
const MAX_SECONDS = 9999;

// ---- Text ------------------------------------------------------------------------------------

/** One spelling for each letter and digit. No capital letter is left, so they can stand for the
 * parts that were recognized: D for a duration, P for a platform, N for a word such as "video". */
function normalized(value: string): string {
  return withoutHiddenText(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{Cf}\p{Mn}ـ]/gu, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/ة/g, "ه")
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/[’‘`]/g, "'")
    .replace(/،/g, ",")
    .replace(/؛/g, ";")
    .replace(/؟/g, "?")
    .replace(/[\n\r]+/g, " . ")
    .replace(/[A-Z]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
/** `\b` knows Latin letters only. */
const START = "(?<![\\p{L}\\p{N}])",
  END = "(?![\\p{L}\\p{N}])";
const pattern = (source: string, flags = "gu") => new RegExp(source, flags);
const words = (list: string) => `${START}(?:${list})${END}`;
const has = (text: string, source: string) => pattern(source, "u").test(text);

// ---- Durations -------------------------------------------------------------------------------

const ONES =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** The forms that a noun such as "seconds" can follow. */
const AR_ONES = [
  "واحد|واحده|احدي",
  "اثنان|اثنين|اثنتان|اثنتين",
  "ثلاث|ثلاثه",
  "اربع|اربعه",
  "خمس|خمسه",
  "ست|سته",
  "سبع|سبعه",
  "ثمان|ثماني|ثمانيه",
  "تسع|تسعه",
  "عشر|عشره",
];
const AR_TENS = [
  "عشرون|عشرين",
  "ثلاثون|ثلاثين",
  "اربعون|اربعين",
  "خمسون|خمسين",
  "ستون|ستين",
  "سبعون|سبعين",
  "ثمانون|ثمانين",
  "تسعون|تسعين",
];
const EN_NUMBER = `(?:(?:${TENS.join("|")})(?:[- ](?:${ONES.slice(0, 9).join("|")}))?|${ONES.join("|")})`,
  AR_NUMBER = `(?:(?:(?:${AR_ONES.slice(0, 9).join("|")}) و)?(?:${AR_TENS.join("|")})|${AR_ONES.join("|")})`,
  NUMBER = `(?:[0-9]{1,4}(?:\\.[0-9]{1,2})?|${EN_NUMBER}|${AR_NUMBER})`;
function numberOf(text: string): number {
  if (/^[0-9]/.test(text)) return Number(text);
  const parts = text.split(/[- ]و?/);
  let sum = 0;
  for (const part of parts) {
    const one = ONES.indexOf(part) + 1 || AR_ONES.findIndex((f) => f.split("|").includes(part)) + 1,
      ten = TENS.indexOf(part) + 1 || AR_TENS.findIndex((f) => f.split("|").includes(part)) + 1;
    sum += one || (ten ? (ten + 1) * 10 : NaN);
  }
  return sum;
}
const SECOND = "seconds?|secs?|s|ثانيه|ثواني|ثوان|ث",
  MINUTE = "minutes?|mins?|دقيقه|دقائق|دقايق",
  HOUR = "hours?|hrs?|ساعه|ساعات";
/** One amount with its unit, or a fixed expression. Each has its value in seconds. */
const SINGLE: readonly (readonly [string, (match: RegExpMatchArray) => number])[] = [
  ["(?:one|1|a) minute and (?:a )?half", () => 90],
  ["(?:one and a half|1 1/2) minutes?", () => 90],
  ["(?:a )?half(?: |-)(?:a |an )?minute", () => 30],
  ["دقيقه ونصف", () => 90],
  ["نصف دقيقه", () => 30],
  ["دقيقتان|دقيقتين", () => 120],
  ["ساعتان|ساعتين", () => 7200],
  [`(?<h>${NUMBER})[ -]?(?:${HOUR})`, (m) => numberOf(m.groups!.h!) * 3600],
  [
    `(?<cm>${NUMBER})[ -]?(?:${MINUTE}|m)(?:,? and |[ ,-]*| و ?)(?<cs>${NUMBER})[ -]?(?:${SECOND})`,
    (m) => numberOf(m.groups!.cm!) * 60 + numberOf(m.groups!.cs!),
  ],
  [`دقيقه و ?(?<as>${NUMBER}) ?(?:${SECOND})`, (m) => 60 + numberOf(m.groups!.as!)],
  [
    `(?:a|an) minute(?:,? and | )(?<os>${NUMBER})[ -]?(?:${SECOND})`,
    (m) => 60 + numberOf(m.groups!.os!),
  ],
  ["دقيقه وثانيه", () => 61],
  [`(?<m>${NUMBER})[ -]?(?:${MINUTE})`, (m) => numberOf(m.groups!.m!) * 60],
  [`(?<s>${NUMBER})[ -]?(?:${SECOND})`, (m) => numberOf(m.groups!.s!)],
  ["a minute", () => 60],
  // Without a number the word also means "precise", so it counts only after "its length is".
  ["(?<=(?:مدته|مدتها|المده|طوله|بطول|لمده|بمده):? ?)دقيقه(?: واحده)?", () => 60],
];
/** "90s" is also a decade. */
const DECADE = words("(?:[0-9]{2})?[2-9]0'?s");
/** Numbers that are no length: the shape of the frame, its size and its rate. */
const RATIO = /(?<![0-9:.])(9:16|16:9|1:1|4:5|5:4|4:3|3:4|2:3|3:2|21:9)(?![0-9:])/g,
  FORMAT =
    /(?<![0-9:.])(?:[0-9]{3,4} ?[x×] ?[0-9]{3,4}|[0-9]{3,4}p|[248]k|[0-9]{2,3} ?fps)(?![\p{L}\p{N}])/gu;
/** "3 tips" and "٣ نصائح" count things. */
const COUNT = pattern(
  `${START}(?:[0-9]{1,2}|${EN_NUMBER}|${AR_NUMBER}) (?:(?:best|top|key|main|big|biggest|important|simple|quick) )?(?:pricing |money )?(?:tips?|ideas?|points?|reasons?|steps?|ways|lessons?|things|examples?|mistakes?|facts|products?|questions?|نصائح|نصيحه|افكار|فكره|نقاط|نقطه|اسباب|سببا|خطوات|خطوه|طرق|طريقه|دروس|درسا|اشياء|امثله|اخطاء|حقائق|منتجات|اسئله)${END}`,
);
/** Any other number, in either script or as a word. */
const AMOUNT = `[0-9\\p{N}⁄½]|${words(
  `${ONES.slice(1).join("|")}|${TENS.join("|")}|hundreds?|thousands?|dozens?|couple|few|several|${[
    ...AR_ONES.slice(1),
    ...AR_TENS,
  ].join("|")}|مئه|مائه|الف|بضع|بضعه`,
)}|${words("one")}(?= ?-| to | or | and )`;
/** A limit or an estimate is not a length. */
const LIMIT = `${words(
  "up to|at most|at least|max|maximum|minimum|tops|or so|or less|or more|or under|or over|or shorter|or longer|no more than|no longer than|less than|more than|not (?:more|longer) than|within|between|or two|or something",
)}|${words(
  "علي الاكثر|علي الاقل|كحد|حد اقصي|حد ادني|اقل من|اكثر من|لا يزيد|لا تزيد|لا يتجاوز|لا تتجاوز|ما يزيد|بحد|بين|تقريبا|حوالي|قرابه|نحو|بحدود|حدود",
)}|(?:${words("under|over|below|above|about|around|approximately|approx|roughly|nearly|almost|circa")}\\.?|(?<=^| )[~≈<>≤≥+±]) ?(?:(?:a|an) )?D|D ?(?:[~+±]|-? ?ish)`;
/** Words for a time or a length without a value, and the beginnings of the same words in languages that
 * the grammar does not know. They only keep a request from being `none`. */
const VAGUE = `D|(?<!\\p{L})(?:sec(?:ond|s${END}|${END})|sekund|segund|minut|mins?${END}|hours?|hrs?${END}|heure|hora|stund|short|brief|quick|long|length|lang${END}|kurz|cort|court|larg|duration|dura|runtime|full|entire|whole|complete|half|halve|quarter|third|double|twice|limit|cap${END}|maxim|minim|extend|extra|condens|trim|time|snappy|tiny|bite)|ثاني|ثوان|دقيق|دقائ|دقاي|ساع|سيكند|منٹ|طول|طويل|قصير|اقصر|اطول|مده|مدت|كامل|نصف|ربع|ثلث|ضعف|سريع|وقت|زمن|اقصي|مختصر|اختصر|اختصار|قصر|\\[redacted\\]`;

// ---- Platforms -------------------------------------------------------------------------------

/** Common spellings of the packaged platforms beside their configured names. */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  tiktok: ["tik tok", "تيكتوك"],
  reels: ["instagram reels", "insta reel", "ig reel", "ريل", "ريلز انستغرام", "ريلز انستجرام"],
  shorts: ["yt short", "شورت", "يوتيوب شورتس"],
};
/** A place that is named and is no preset, so the text can mean another platform. */
const ELSEWHERE = `${START}(?:snapchat|facebook|fb|twitter|x\\.com|linkedin|pinterest|threads|youtube|yt|instagram|insta|ig|igtv|vimeo|twitch|whatsapp|telegram|triller|likee|kwai|kuaishou|douyin|bilibili|weibo|wechat|rumble|reddit|discord|(?:و|ف)?(?:لل|ل|ب|علي |ال)?(?:سناب|سنابشات|فيسبوك|فيس|تويتر|لينكدان|لينكد|بنترست|يوتيوب|انستغرام|انستجرام|انستا|واتساب|واتس|تلغرام|تليجرام|ستوري))${END}`;
/** Words for the shape of the frame. One that does not fit the platform leaves it open. */
const SHAPES: readonly (readonly [string, PlatformPreset["aspect"]])[] = [
  [words("square|مربع|مربعه"), "1:1"],
  [words("landscape|horizontal|widescreen|افقي|افقيه|عرضي"), "16:9"],
  [words("vertical|portrait|عمودي|عموديه|طولي"), "9:16"],
];
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ -]");
/** Each name with its other number: "Reels" and "Reel". */
function spellings({ id, names }: PlatformPreset): string[] {
  return [...names, ...(Object.hasOwn(ALIASES, id) ? ALIASES[id]! : [])]
    .map(normalized)
    .flatMap((n) =>
      !/[a-z]$/.test(n) ? [n] : n.endsWith("s") ? [n, n.slice(0, -1)] : [n, `${n}s`],
    );
}

// ---- Forms -----------------------------------------------------------------------------------

/** "Cut" and "edit" are verbs too, so they need an article or a unit before them. */
const NOUN = `${words("videos?|clips?|montages?|versions?|(?:ال)?(?:فيديو|فديو|مقطعا?|كليب|مونتاج|نسخه)")}|(?<=${START}(?:a|an|the|seconds?|secs?|minutes?|mins?|[0-9]s)[ -])(?:cut|edit|post)${END}`;
/** Words before a noun that say what it is like. These would say something else about it. */
const ADJECTIVES =
  "(?:(?!(?:a|an|one|another|turn|convert|transform|edit|cut|trim|shorten|use|take|upload|import|open|of|from|for|with|to|in|into|on|at|by|about|my|our|your|his|her|their|the|this|that|these|those|not|no|and|or|like|than|as|source|original|old|existing|previous|last|first|next|intro|outro|hook|opening|ending|teaser|music|background|two|three|four|five|both|all|every|each) )[a-z']+ ){0,3}";
/** Parts of a video that have a length of their own. */
const PART = words(
  "intro|outro|hook|opening|ending|teaser|pause|silence|gap|fade|transition|title|logo|cta|freeze|song|music|b-roll|مقدمه|خاتمه|نهايه|بدايه|موسيقي|شعار|صمت|انتقال|عنوان",
);
const ARTICLE = "(?:(?:a|an|one|another) )?";
/** What a new video can follow: the start of a sentence, or a word that asks for one. A video that
 * something is made "of", "from" or "about" does not count, and neither does "my" or "this" one. */
const LEAD = `(?:^|[.!?:>"(\\[] ?|${START}(?:make|make (?:it|this|that)|cut|create|produce|generate|build|render|record|deliver|export|need|want|would like|(?:i|we)'d like|give me|get me|make me|me|us|into|to(?= an? )|as|it|please|اصنع|اصنعي|اعمل|اعملي|اعملوا|انشئ|انشئي|انتج|جهز|جهزي|سو|سوي|سوي لي|اريد|نريد|ابغي|ابي|بدي|عايز|عايزه|عاوز|عاوزه|احتاج|محتاج|الي|لي|لنا) )`;
/** A platform, or a video for one. The word "video" alone is one only when no platform is named. */
const target = (named: boolean) =>
  named ? "(?:P(?:[ -]N)?|N (?:(?:for|on|as|علي|الي|ل) (?:a |my |our )?)?P)" : "N";
const LONG = "(?:[ -](?:long|in length|duration))?";
/** The value has to end there. "5 seconds of intro" is the length of something else. */
const FOLLOW =
  '(?= ?(?:$|[.,;:!?)\\]"]|(?:about|with|on|for|from|and|using|featuring|showing|please|that|which|where|by|so|to|عن|من|مع|على|علي|بدون|فيه|وفيه|يشرح|يتحدث|و\\p{L}+)(?!\\p{L})))';
const SEPARATOR =
  "(?: (?:رائع|جديد|قصير|احترافي|ممتع|جذاب|عمودي|واحد))*(?: ?[,:(-] ?| )(?:(?:of|at|lasting|running|that(?:'s| is| lasts| runs)|which (?:is|lasts|runs)|with a (?:length|duration|runtime) of|should be|must be|to be|مدته|مدتها|ومدته|بمده|لمده|طوله|طولها|بطول|من) ?:? ?)?(?:(?:exactly|just|only|precisely) )?";
/** "A video of 45 seconds for TikTok" */
const BETWEEN = `${LEAD}${ARTICLE}${ADJECTIVES}N${SEPARATOR}D${LONG} (?:(?:for|on|علي|ل) (?:my |our )?)?P${END}`;
const NOT = words(
  "not|no|never|don't|dont|do not|doesn't|isn't|shouldn't|avoid|without|instead|لا|ليس|ليست|مش|مو|بدون|دون|غير|بدل|بدلا",
);
/** Whether one of the forms is in the text, with no negation before it in its sentence. */
function states(text: string, forms: readonly string[]): boolean {
  return forms.some((form) =>
    [...text.matchAll(pattern(form))].some((m) => {
      const sentence = text
        .slice(0, m.index + m[0].length)
        .split(/[.!?;]/)
        .at(-1)!;
      return !has(sentence, NOT);
    }),
  );
}

interface Marked {
  readonly text: string;
  readonly durations: readonly number[];
  readonly platforms: ReadonlySet<string>;
  readonly ratios: readonly string[];
  /** A number that the normal form could have changed, such as "45²". */
  readonly unreadable: boolean;
}
function marked(raw: string, presets: readonly PlatformPreset[]): Marked {
  const durations: number[] = [],
    platforms = new Set<string>(),
    ratios: string[] = [],
    ids = new Map(presets.flatMap((p) => spellings(p).map((name) => [name, p.id] as const))),
    // "Short" alone is mostly the adjective. As a noun it has an end or a preposition after it.
    names = [...ids.keys()]
      .sort((a, b) => b.length - a.length)
      .map((n) =>
        n === "short"
          ? "short(?= ?(?:$|[.,;:!?]|(?:of|about|with|on|for|from|that|and) ))(?<!(?:it|video|clip|too|be|is|keep|very|so) short)"
          : escaped(n),
      )
      .join("|");
  let text = normalized(raw)
    .replace(RATIO, (ratio) => {
      ratios.push(ratio);
      return " ";
    })
    .replace(FORMAT, " ")
    // Before the platforms, so that a "highlight reel" is a kind of video and no Reel.
    .replace(pattern(`${START}(?:highlights?|demo|show|sizzle|blooper)[ -]?reels?${END}`), "N")
    .replace(pattern(`${START}(?:(?:لل|بال|ال|ل|ب)(?=\\p{L}))?(${names})${END}`), (_all, name) => {
      platforms.add(ids.get(String(name).replace(/-/g, " ")) ?? ids.get(String(name)) ?? "");
      return "P";
    })
    .replace(pattern(NOUN), "N");
  if (!has(text, DECADE))
    text = text.replace(
      pattern(`${START}(?:${SINGLE.map(([form], n) => `(?<x${n}>${form})`).join("|")})${END}`),
      (...found) => {
        const groups = found.at(-1) as Record<string, string | undefined>,
          index = SINGLE.findIndex((_, n) => groups[`x${n}`] !== undefined);
        durations.push(SINGLE[index]![1]({ groups } as unknown as RegExpMatchArray));
        return "D";
      },
    );
  return {
    text: text.replace(COUNT, " ").replace(/ +/g, " ").trim(),
    durations,
    platforms,
    ratios,
    unreadable: /\p{No}/u.test(raw),
  };
}

function platformOf(m: Marked, presets: readonly PlatformPreset[]): ShortFormIntent["platform"] {
  const [id] = m.platforms,
    preset = presets.find((p) => p.id === id);
  if (
    !preset ||
    m.platforms.size !== 1 ||
    has(m.text, ELSEWHERE) ||
    m.ratios.some((ratio) => ratio !== preset.aspect) ||
    SHAPES.some(([shape, aspect]) => aspect !== preset.aspect && has(m.text, shape))
  )
    return UNKNOWN;
  return states(m.text, [
    `${LEAD}${ARTICLE}${ADJECTIVES}(?:D${LONG}[ -]${ADJECTIVES})?${target(true)}${END}`,
    `(?:^|[.!?:] ?)(?:for|on|علي|ل) ?(?:a |my )?P${END}`,
    `${START}(?:N|D(?: long)?|it|this|that) (?:for|on|علي|ل) ?(?:my |our )?P${END}`,
    BETWEEN,
  ])
    ? { kind: "explicit", value: preset.id }
    : UNKNOWN;
}
function durationOf(m: Marked): Stated<number> {
  const { text, durations } = m,
    named = m.platforms.size > 0;
  if (m.unreadable || has(text, `${AMOUNT}|${DECADE}`)) return UNKNOWN;
  if (!durations.length) {
    // The grammar has to know the language before it can say that nothing is there.
    const recognized =
      !/[^\p{Script=Latin}\p{Script=Arabic}\P{L}]/u.test(text) &&
      states(text, [`${LEAD}${ARTICLE}${ADJECTIVES}${target(named)}${END}`]);
    return recognized && !has(text, `${VAGUE}|${LIMIT}`) ? { kind: "none" } : UNKNOWN;
  }
  const [seconds] = durations,
    video = `${LEAD}${ARTICLE}${ADJECTIVES}${target(named)}`;
  if (
    durations.length !== 1 ||
    !Number.isInteger(seconds) ||
    seconds! < 1 ||
    seconds! > MAX_SECONDS ||
    has(text, LIMIT)
  )
    return UNKNOWN;
  // The length stands beside the video.
  const attached = states(text, [
      `${LEAD}${ARTICLE}${ADJECTIVES}D${LONG}[ -]${ADJECTIVES}${target(named)}${END}`,
      `${video}${SEPARATOR}D${LONG}${FOLLOW}`,
      BETWEEN,
    ]),
    // Or the sentence is about nothing else that could have one.
    alone = () =>
      !has(text, PART) &&
      states(text, [
        `${START}(?:make|keep|cut|trim|shorten|bring|get) (?:it|this|that|(?:the|this|my) N) (?:down )?(?:to )?(?:be )?(?:exactly )?D${LONG}${FOLLOW}`,
        `${START}(?:cut|trim|shorten|condense|reduce)(?: [\\p{L}']+){1,6}? (?:down )?to (?:exactly )?D${LONG}${FOLLOW}`,
        // "I want 61 seconds for TikTok". Not "people leave in 3 seconds on TikTok".
        `${LEAD}(?:exactly )?D${LONG} (?:for|ل) ?(?:my |our )?P${FOLLOW}`,
        `${START}it (?:should|must|has to|needs to) (?:be|last|run) (?:exactly )?D${LONG}${FOLLOW}`,
        `(?:^|[.!?,;] ?)(?:the )?(?:target )?(?:length|duration|runtime) ?(?::|=|is|of|should be|must be) ?(?:exactly )?D${FOLLOW}`,
        `${video}[^.!?;]*, ?(?:exactly )?D${LONG}(?= ?(?:[.!?]|$))`,
        `(?:^|[.!?,;] ?)(?:المده|الطول|مدته|ومدته|بمده|لمده|بطول|طوله) ?:? ?D${FOLLOW}`,
      ]);
  if (!attached && !alone()) return UNKNOWN;
  return { kind: "explicit", value: seconds! };
}

/** The preferences are standing text beside the request. They never state a value here, but one that
 * disagrees with the request leaves it open which of them the creator means. */
export function shortFormIntent(
  creator: Creator,
  presets: readonly PlatformPreset[],
): ShortFormIntent {
  // The text that the model reads. Whatever was taken out as a credential is not there for either.
  const { request, preferences } = creatorText(creator),
    own = marked(request, presets),
    platform = platformOf(own, presets),
    durationSeconds = durationOf(own);
  if (preferences === undefined) return { platform, durationSeconds };
  const other = marked(preferences, presets),
    samePlatform =
      !has(other.text, ELSEWHERE) &&
      [...other.platforms].every((id) => platform.kind === "explicit" && id === platform.value),
    sameDuration =
      !other.unreadable &&
      !has(other.text, `${AMOUNT}|${DECADE}`) &&
      (durationSeconds.kind === "explicit"
        ? other.durations.every((s) => s === durationSeconds.value)
        : !has(other.text, `${VAGUE}|${LIMIT}`));
  return {
    platform: samePlatform ? platform : UNKNOWN,
    durationSeconds: sameDuration ? durationSeconds : UNKNOWN,
  };
}

/** The part of a reading that the creator can have stated. */
type Constraints = Pick<ShortFormReading, "platform" | "durationSeconds">;
/** Whether the video of a reading leaves something that the request states. A reading without a
 * duration has the default of its platform. */
export function contradictsIntent(
  intent: ShortFormIntent,
  { platform, durationSeconds }: Constraints,
  presets: readonly PlatformPreset[],
): boolean {
  const fallback = presets.find((p) => p.id === platform)?.defaultDurationUs,
    seconds = durationSeconds ?? (fallback === undefined ? null : Number(fallback) / 1_000_000);
  return (
    (intent.platform.kind === "explicit" && intent.platform.value !== platform) ||
    (intent.durationSeconds.kind === "explicit" && intent.durationSeconds.value !== seconds)
  );
}
/** Whether only `second` is wrong. `first` keeps to every stated value, and for each value in which
 * the two differ the request settles which one is right, or shows that it asks for none. No request
 * asks for "no platform", so that value has to be stated. */
export const introducedBySecond = (
  intent: ShortFormIntent,
  first: Constraints,
  second: Constraints,
  presets: readonly PlatformPreset[],
): boolean =>
  !contradictsIntent(intent, first, presets) &&
  (["platform", "durationSeconds"] as const).every(
    (field) => first[field] === second[field] || intent[field].kind !== "unknown",
  );
