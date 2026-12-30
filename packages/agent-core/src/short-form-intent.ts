/** QA-PRELLM-R2-2 and R3-2: what the creator's own words say about the platform and the length, without
 * a model. Two readings of a model can only disagree. This is the evidence that says which one is wrong.
 * A creator who sets both in the fields of the request needs none of it (`targetIntent`).
 *
 * It is a closed grammar for English and Arabic, and no language understanding. A value is `explicit`
 * only when the text states it once, in one of the forms below. A length is `unclear` when the text
 * has one that is neither in such a form nor, by one of the forms in `elsewhere`, the length of
 * something else: two values, a range, a limit such as "up to", a number without its unit. Nobody may
 * guess it, so the run asks for the fields. `none` needs a request that the grammar recognizes and
 * that has no word for a time, a length or an amount. Everything else is `unknown`, such as "short" or
 * another language. An unknown value proves nothing, so nobody may act on it.
 *
 * The result depends on the text and the presets alone, so a restarted run reads the same. A change
 * of the grammar can stop a run that is in progress, and it never changes a stored plan. */
import { withoutHiddenText } from "@editagent/domain";
import type { PlatformPreset, RunTarget, ShortFormReading } from "@editagent/schemas";
import { creatorText } from "./context.js";
import { withoutQuotations } from "./quotations.js";

export type Stated<T> =
  | { readonly kind: "explicit"; readonly value: T }
  | { readonly kind: "none" }
  | { readonly kind: "unknown" };
export interface ShortFormIntent {
  /** Never `none`: a request without a platform is one that the presets do not serve. */
  readonly platform: Exclude<Stated<string>, { kind: "none" }>;
  readonly durationSeconds: Stated<number> | { readonly kind: "unclear" };
}
type Creator = Parameters<typeof creatorText>[0];
const UNKNOWN = { kind: "unknown" } as const,
  UNCLEAR = { kind: "unclear" } as const;
/** Above it the refusal has no field that is wide enough. */
const MAX_SECONDS = 9999;

// ---- Text ------------------------------------------------------------------------------------

/** One spelling for each letter and digit. No capital letter is left, so they can stand for the
 * parts that were recognized: D for a duration, P for a platform, N for a word such as "video", X for
 * the duration of something else, Y for a decade, Q for a quotation and T for one that has a number or a time in it. */
function normalized(value: string): string {
  return withoutQuotations(
    withoutHiddenText(value).replace(/＂/g, '"').replace(/[⟦⟧]/g, " "),
    (quoted) => (has(spelled(quoted), TIMED) ? "⟦1⟧" : "⟦0⟧"),
  )
    .split(/(⟦[01]⟧)/)
    .map((part) => (part === "⟦1⟧" ? " T " : part === "⟦0⟧" ? " Q " : ` ${spelled(part)} `))
    .join("")
    .replace(/ +/g, " ")
    .replace(/ (?=[.,;:!?)])/g, "")
    .trim();
}
function spelled(value: string): string {
  return (
    withoutHiddenText(value)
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
      // "ل61" is two words.
      .replace(/(?<=(?:^|[^\p{L}\p{N}])[وفبل])(?=[0-9])/gu, " ")
      .replace(/[\n\r]+/g, " . ")
      .replace(/[A-Z]/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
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
  ["(?:an?|one|1) hour and (?:a )?half|ساعه ونصف", () => 5400],
  ["(?:an? )?half(?: |-)(?:an? )?hour|نصف ساعه", () => 1800],
  ["(?:an? )?quarter(?: |-)(?:of )?(?:an )?hour|ربع ساعه", () => 900],
  ["(?:an? )?hour(?= long|-long)", () => 3600],
  ["(?:an? |one[ -])?minute(?= long|-long)", () => 60],
  ["(?:one|1|a) minute and (?:a )?half", () => 90],
  ["(?:one and a half|1 1/2) minutes?", () => 90],
  ["(?:a )?half(?: |-)(?:a |an )?minute", () => 30],
  ["دقيقه ونصف", () => 90],
  ["نصف دقيقه", () => 30],
  ["دقيقتان|دقيقتين", () => 120],
  ["ثانيتان|ثانيتين", () => 2],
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
  ["دقيقه واحده", () => 60],
  // Without a number the word also means "precise", so it counts only after "its length is".
  ["(?<=(?:مدته|مدتها|المده|طوله|بطول|لمده|بمده):? ?)دقيقه(?: واحده)?", () => 60],
];
/** "90s" is also a decade. With a century, or beside one of these words, it is nothing else. */
const DECADE = words("[2-9]0'?s"),
  CERTAIN_DECADE = `${words("(?:18|19|20)[0-9]0'?s")}|(?<=${START}(?:the|early|late|mid)[ -])[0-9]0'?s${END}|${START}'?[0-9]0'?s(?= (?:styles?|music|nostalgia|nostalgic|retro|vibes?|aesthetics?|fashion|looks?|themed?|hits|songs?|kids?|films?|movies?|feel|inspired)${END})`;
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
/** A limit or an estimate is not a length. These words count only beside a duration. */
const LIMIT_BEFORE = `${words(
    "up to|at most|at least|max|maximum|minimum|no more than|no longer than|no less than|no shorter than|less than|more than|longer than|shorter than|not (?:more|longer|less|shorter) than|exceed|exceeds|exceeding|within|between|under|over|below|above|about|around|approximately|approx|roughly|nearly|almost|circa",
  )}|${words(
    "علي الاكثر|علي الاقل|كحد|حد اقصي|حد ادني|اقل من|اكثر من|لا يزيد|لا تزيد|لا يتجاوز|لا تتجاوز|ما يزيد|بحد|بين|تقريبا|حوالي|قرابه|نحو|بحدود|حدود",
  )}|(?<=^| )[~≈<>≤≥+±]`,
  LIMIT_AFTER = `${words(
    "or so|or less|or more|or under|or over|or shorter|or longer|or two|or something|or thereabouts|max|maximum|minimum|tops|at most|at least|give or take|approximately|approx|roughly|تقريبا|علي الاكثر|علي الاقل|كحد (?:اقصي|ادني)|او اقل|او اكثر",
  )}(?! ?[0-9])|[~+±]|-? ?ish`,
  LIMIT = `(?:${LIMIT_BEFORE})\\.?(?: [\\p{L}']+){0,2} ?D|D(?:[ -](?:long|P|N))*,? ?(?:${LIMIT_AFTER})`;
/** What makes a quotation one that has a time in it. */
const TIMED = `${AMOUNT}|${words(`${SECOND}|${MINUTE}|${HOUR}`)}`;
/** What comes before a quotation that is a subject, a title or a text on the screen. */
const QUOTES = `(?<!${START}(?:about|on|quote|quotes|quoting|titled|called|named|says|saying|said|reads|reading|phrase|line|text|caption|title|headline|words?|hook|prompt|song|slogan|question|عن|بعنوان|عنوان|عباره|جمله|مقوله|اقتباس|سؤال|كلمه|نص|بنص|حول):? )T`;
/** Words for a time or a length without a value, and the beginnings of the same words in languages that
 * the grammar does not know. They only keep a request from being `none`. */
const VAGUE = `[DXY]|${QUOTES}|(?<!\\p{L})(?:sec(?:ond|s${END}|${END})|sekund|segund|minut|mins?${END}|hours?|hrs?${END}|heure|hora|stund|short|brief|quick|long|length|lang${END}|kurz|cort|court|larg|duration|dura|runtime|full|entire|whole|complete|half|halve|quarter|third|double|twice|limit|cap${END}|maxim|minim|extend|extra|condens|trim|time|snappy|tiny|bite)|ثاني|ثوان|دقيق|دقائ|دقاي|ساع|سيكند|منٹ|طول|طويل|قصير|اقصر|اطول|مده|مدت|كامل|نصف|ربع|ثلث|ضعف|سريع|وقت|زمن|اقصي|مختصر|اختصر|اختصار|قصر|\\[redacted\\]`;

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
const NO_ADJECTIVE =
    "(?!(?:a|an|one|another|turn|convert|transform|edit|cut|trim|shorten|use|take|upload|import|open|of|from|for|with|to|in|into|on|at|by|about|my|our|your|his|her|their|the|this|that|these|those|not|no|and|or|like|than|as|source|original|old|existing|previous|last|first|next|intro|outro|hook|opening|ending|teaser|music|background|two|three|four|five|both|all|every|each),? )",
  ADJECTIVES = `(?:${NO_ADJECTIVE}[a-z']+ ){0,3}`,
  /** Before a length, where "a cinematic, 45-second video" has a comma. */
  LISTED = `(?:${NO_ADJECTIVE}[a-z']+,? ){0,3}`;
/** Parts of a video that have a length of their own. */
const SECTION =
    "intro|outro|hook|opening|ending|teaser|pause|silence|gap|fade|transition|freeze|(?:و|ب|ال|بال|لل)?(?:مقدمه|خاتمه|نهايه|بدايه|صمت|انتقال)",
  PART = words(`${SECTION}|title|logo|cta|black|song|music|b-roll|موسيقي|شعار|عنوان`);
const ARTICLE = "(?:(?:a|an|one|another) )?";
/** What a new video can follow: the start of a sentence, or a word that asks for one. A video that
 * something is made "of", "from" or "about" does not count, and neither does "my" or "this" one. */
const LEAD = `(?:^|[.!?:>"(\\[] ?|${START}(?:make|make (?:it|this|that)|cut|create|produce|generate|build|render|record|deliver|export|need|want|would like|(?:i|we)'d like|give me|get me|make me|me|us|into|to(?= an? )|as|it|please|اصنع|اصنعي|اعمل|اعملي|اعملوا|انشئ|انشئي|انتج|جهز|جهزي|سو|سوي|سوي لي|اريد|نريد|ابغي|ابي|بدي|عايز|عايزه|عاوز|عاوزه|احتاج|محتاج|الي|لي|لنا) )`;
/** A platform, or a video for one. The word "video" alone is one only when no platform is named. */
const target = (named: boolean) =>
  named ? "(?:P(?:[ -]N)?|N (?:(?:for|on|as|علي|الي|ل) (?:a |my |our )?)?P)" : "N";
const LONG =
  "(?:[ -](?:long|in length|duration))?(?:,? (?:in total|total|overall|exactly|بالضبط|تماما|فقط))?";
/** The value has to end there. "5 seconds of intro" is the length of something else. */
const FOLLOW =
  '(?= ?(?:$|[.,;:!?)\\]"]|(?:about|with|on|for|from|and|using|featuring|showing|titled|called|named|please|that|which|where|by|so|to|بعنوان|عن|من|مع|على|علي|بدون|فيه|وفيه|يشرح|يتحدث|و\\p{L}+)(?!\\p{L})))';
const SEPARATOR =
  "(?: (?:رائع|جديد|قصير|احترافي|ممتع|جذاب|عمودي|واحد))*(?: ?[,:(-] ?| )(?:(?:of|at|lasting|running|that(?:'s| is| lasts| runs| (?:must|should|will|has to|needs to) (?:be|last|run))|which (?:is|lasts|runs)|with a (?:length|duration|runtime) of|should be|must be|to be|مدته|مدتها|ومدته|بمده|لمده|طوله|طولها|بطول|من) ?:? ?)?(?:(?:exactly|just|only|precisely) )?";
/** "A video of 45 seconds for TikTok" */
const BETWEEN = `${LEAD}${ARTICLE}${ADJECTIVES}N${SEPARATOR}D${LONG} (?:(?:for|on|علي|ل) (?:my |our )?)?P${END}`;
/** A sentence about the length of the result, wherever it stands in the request. */
const FINAL = "(?:finished|final|resulting|output|edited|complete|completed|whole|entire)",
  MUST =
    "(?:must|should|shall|will|has to|have to|needs to|need to|ought to|is to) (?:only |also )?(?:be|last|run|have an? (?:total )?(?:length|duration|runtime|running time) of)(?: for)?",
  EXACT = "(?:(?:exactly|just|only|precisely) )?",
  RESULT: readonly string[] = [
    // "The finished video must be exactly 61 seconds long."
    `${START}(?:(?:the|this|my|our|your) )?(?:${FINAL} )*(?:N|P(?: N)?) ${MUST} ${EXACT}D${LONG}${FOLLOW}`,
    `${START}${FINAL} (?:N|P(?: N)?|result|cut|edit|version|output)(?: ${MUST}| is| lasts| runs)?:? ?${EXACT}D${LONG}${FOLLOW}`,
    `${START}(?:the )?(?:result|output) (?:${MUST}|is|lasts|runs) ${EXACT}D${LONG}${FOLLOW}`,
    `${START}(?:length|duration|runtime|running time) of (?:the|this|my|our) (?:${FINAL} )*(?:N|P(?: N)?|result|output)(?: ?[:=]| is| ${MUST}) ?${EXACT}D${LONG}${FOLLOW}`,
    `${START}(?:${FINAL}|target|total|desired) (?:N |P )?(?:length|duration|runtime|running time)(?: ?[:=]| is| of| ${MUST})? ?${EXACT}D${LONG}${FOLLOW}`,
    `${START}(?:its|(?:the|this|my|our) (?:N|P)(?:'s)?) (?:length|duration|runtime|running time)(?: ?[:=]| is| ${MUST}) ?${EXACT}D${LONG}${FOLLOW}`,
    // The same in Arabic, where the words can stand in several orders.
    `(?:^|[.!?,;] ?)(?=[^.!?;]{0,80}(?:يجب|لازم|ينبغي|يلزم|نهائي|ناتج|اجمالي|الكلي|مطلوب))(?=[^.!?;]{0,80}(?:[NP]|طول|مد[هت]))(?:(?:و?(?:يجب|لازم|ينبغي|يلزم|اريد|نريد|اجعل|اجعلي|خلي)|ان|ي?كون|تكون|و?(?:ال)?(?:طول|مده)|N|P|(?:ال)?(?:نهائي|نهائيه|ناتج|ناتجه|كلي|كليه|اجمالي|اجماليه|مطلوب|مطلوبه)|كله|كاملا|هو|هي|مدته|مدتها|طوله|طولها|بطول|بمده|لمده|بالضبط|تماما) ){1,10}:? ?D${LONG}${FOLLOW}`,
  ];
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

// ---- The length of something else ------------------------------------------------------------

/** What a creator cuts a video from, or tells of. A video or a platform is not here, because it can be
 * the result too. */
const SOURCE =
    "episodes?|podcasts?|interviews?|recordings?|footage|streams?|livestreams?|webinars?|lectures?|talks?|calls?|meetings?|movies?|films?|documentar(?:y|ies)|sessions?|files?|source|conversations?|speech|sermon|keynote|presentation|vlogs?",
  /** What a video can be about and that takes a time. */
  LASTING = `${SOURCE}|songs?|flights?|trips?|journeys?|races?|workouts?|routines?|walks?|runs?|drives?|commutes?|naps?|breaks?|shifts?|games?|match|matches|concerts?|marathons?|rules?|recipes?|meals?|dinners?|exercises?|habits?|challenges?|meditations?|hacks?|tricks?|methods?|techniques?|delays?|waits?|planks?|sprints?|hikes?|pitch|pitches|attention spans?|silences?`,
  /** In Arabic the pronoun of "its length" shows whose length it is, unless both are masculine. */
  ARABIC =
    "(?:(?:ال)?(?:حلقه|مقابله|مقابلتي|محاضره|محاضرتي|مكالمه|جلسه|ندوه|رحله|مباراه|اغنيه|وصفه) (?:مدتها|طولها|استمرت)|(?:ال)?(?:بودكاست|تسجيل|تسجيلي|فيلم|فلم|اجتماع|بث|خطاب|حوار|تمرين|تحدي) (?:مدته|طوله|استمر))",
  OWNED = "(?:my|our|his|her|their|your|this|that)",
  ANY = `(?:a|an|the|${OWNED})`,
  /** The noun must not go on to a video: "a 61-second music video". */
  ENDS = "(?![\\p{L}\\p{N}])(?![ -](?!(?:for|on|in|and|to|with) )(?:[a-z']+ )?[NP])",
  LASTS = "(?:is|was|lasts|lasted|runs|ran|took|takes)",
  NEARLY = "(?:(?:exactly|just|only|about|over|under|almost|nearly) )?";
/** The places where a duration belongs to something that is not the result. The list is closed: in any
 * other place it can be the length that the creator wants. */
const ELSEWHERE_LENGTH: readonly RegExp[] = [
  // A part of the video: "a 5-second intro", "5 seconds of silence", "an intro of 5 seconds".
  `D(?=(?:[ -]long)?(?: of (?:${ANY} )?|[ -])${ADJECTIVES}${PART}${ENDS})`,
  `(?<=${words(SECTION)}(?: \\(| of| lasting| that ${LASTS}| (?:should|must) be| من| مدتها| مدته| طولها| بطول)? )D`,
  `(?<=${words(SECTION)} ?\\()D`,
  `(?<=(?:^|[.!?;] ?)(?:(?![PN])[^.!?;]){0,80}${words(SECTION)}, )D`,
  // "The first 5 seconds", "a cut every 5 seconds".
  `(?<=${START}(?:first|opening|next|every|each|(?:the|its|${OWNED}) (?:very )?(?:last|final|initial)|اول|اخر|كل) )D(?!(?:[ -]long)?[ -]${ADJECTIVES}[NP])`,
  // The source: "from a 61-second clip", "turn my 61-second video into", "my 2-hour interview".
  `(?<=${START}(?:from|out of) ${ANY} ${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}(?:[NP]|(?:${SOURCE}))${END})`,
  `(?<=${START}(?:turn|convert|transform|repurpose|cut|trim|edit|make) (?:${ANY} )?${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}(?:N|${SOURCE})${END}[^.!?;]{0,80} (?:into|to an?) )`,
  `(?<=${START}(?:turn|convert|transform|repurpose) (?:${ANY} )?${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}P [^.!?;]{0,80}?into )`,
  `(?<=${START}(?:trim|shorten|condense|summari[sz]e) ${ANY} ${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}N${END})`,
  `(?<=${START}(?:the|${OWNED}) ${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}(?:${SOURCE})${ENDS})`,
  `(?<=${START}(?:from|out of) ${ANY} ${ADJECTIVES}(?:N|${SOURCE}) ?\\()D(?= ?(?:long)?\\))`,
  `(?<=(?:^|[.!?;,] ?)(?:and |but )?(?:my|our|this|the (?:original|source|attached|uploaded)) ${ADJECTIVES}(?:N|${SOURCE}) ${LASTS} ${NEARLY})D`,
  // A place in the video or in the source.
  `(?<=${START}(?:add|show|put|place|insert|display)(?: [a-z']+){1,4} at )D`,
  `(?<=${START}(?:start|starts|starting|begin|begins|beginning) (?:at|from|after) )D`,
  `(?<=${START}(?:saw|seen|watched|liked|loved) (?:[a-z']+ ){0,3}an? )D`,
  `(?<=${START}(?:من|حول|حولي|عن) (?:هذه |هذا )?${ARABIC} |عن (?:ال)?قاعده |(?:^|[.!?;,] ?)${ARABIC} )D`,
  // The subject: "about the 3-second rule", "about a movie that is 2 hours long".
  `(?<=${START}(?:about|on|explaining|explains) (?:${ANY} )?${ADJECTIVES})D(?=(?:[ -]long)?[ -]${ADJECTIVES}(?:${LASTING})${ENDS})`,
  `(?<=${START}about ${ANY} ${ADJECTIVES}(?:${LASTING}) (?:(?:that|which) ${LASTS}|lasting) ${NEARLY})D`,
  // What people do, and phrases.
  `(?<=${START}(?:viewers|people|users|audiences?|they|everyone|most) (?:[a-z']+ ){0,2}(?:leave|leaves|scroll|swipe|decide|skip|drop|lose|click|quit|bounce)(?: [a-z']+){0,2} (?:in|within|after) ${NEARLY})D`,
  `(?<=${START}(?:spent|spend|spending|waited|waiting|worked|trained|practiced|slept) ${NEARLY})D`,
  `(?<=${START}(?:words|beats|times|steps) )D`,
  `(?<=(?:^|[.!?,;] ?)(?:please )?(?:just )?take )D(?= to )`,
  `D(?= (?:ago|earlier|later|old|قبل|مضت)${END})`,
].map((source) => pattern(source));

// ---- A length that is there and has no clear value -------------------------------------------

/** A number that is no year. */
const BARE = `(?:(?!(?:19|20)[0-9]{2}${END})[0-9]+(?:[.,][0-9]+)?|${EN_NUMBER}|${AR_NUMBER}) ?m?`,
  STOPS = `(?= ?(?:$|[.!?,;)]|(?:long|max|maximum|tops|or|to|P|N)${END}))`,
  LENGTH = "(?:length|duration|runtime|running time)";
const OPEN: readonly string[] = [
  // A range or a second number beside a duration: "45 to 61 seconds", "one hundred and sixty seconds".
  `(?:${AMOUNT})[ -]?(?:(?:to|or|and|until|till|الي|او|و)|[-,.])? ?(?:a |an )?D`,
  `D,? ?(?:to|or|and|until|till|الي|او|و|-) ?(?:an? )?(?:${AMOUNT}|${words("second|half|ثانيه|نصف")})`,
  // A number without its unit: "a 61 TikTok", "TikTok, 61", "actually 45".
  `${START}an? ${BARE}[ -]?(?:long )?[PN]${END}`,
  `[PN](?:,| \\(|:| -)? ?${BARE}${STOPS}`,
  `${START}(?:actually|make (?:it|that)|rather|sorry|no,?|instead|or|keep it(?: to| at| under)?|(?:cut|trim) it(?: down)? to|down to|up to|at most|under|max|be|exactly|${LENGTH}(?: is| of|:)?|بل|(?:ال)?(?:نهائي|نهائيه|ناتج)|يكون|تكون|خليه|خليها|او|مدته|مدتها|المده|بطول) ?:? ?(?:exactly |about |like |to )?${BARE}${STOPS}`,
  // An amount that is not one: "a few seconds". Not "the first few seconds".
  `(?<!${START}(?:first|last|opening|final|next|every|اول|اخر|كل) )${START}(?:few|couple|several|some|(?:ل|ب)?بضع|(?:ل|ب)?بضعه|(?:ل|ب)?عده) (?:of |more )?(?:${SECOND}|${MINUTE}|${HOUR})${END}`,
  `[0-9] ?-?ish${END}`,
  `[0-9] (?:full|whole|more|extra|real|odd|of|good) (?:${SECOND}|${MINUTE}|${HOUR})${END}`,
  // Units and notations that the grammar does not read.
  `[0-9] ?-?(?:ms|milliseconds?|frames?|secondes?|segundos?|sekunden?|secondi|minuten|minutos?|minuti|saniye|dakika|detik|menit|секунд\\p{L}*|минут\\p{L}*|秒|分|초|분|सेकंड|मिनट|سيكنڈ|سيكند|منٹ)`,
  `(?<!${START}(?:at|عند|الساعه) )(?<![0-9:])[0-9]{1,2}:[0-9]{2}(?![0-9:])(?! ?(?:am|pm)${END})`,
  `${START}[2-9]0'?s(?= ?(?:$|[.,;:!?)]|${ADJECTIVES}[PN]${END}|(?:long|max|about|with|for|on|from|of|and|or|to)${END}))`,
  // A length that follows from another one.
  `${START}as (?:long|short) as (?:possible|allowed|permitted|the|my|our|it can|we can|P)${END}`,
  `${START}(?:same|full|whole|entire|original|maximum|max|minimum|half|double|twice) (?:the |its |of the |my )?(?:allowed |possible |original )?${LENGTH}(?= ?(?:$|[.,;:!?)]|(?:as|of|for|with|and|that)${END}))`,
  `${START}(?:half|double|twice) (?:as|the|its) (?:long|short|${LENGTH})${END}`,
  `${START}(?:cut|trim|shorten|reduce) (?:it|this|that|${ANY} N) (?:down )?(?:in|by|to) half${END}`,
  `${START}(?:to|at|hit|use|fill|reach) the (?:time )?(?:limit|max|maximum|cap)${END}`,
  `${START}(?:(?:ب|ل)?نفس|(?:ب|ل)?نصف|ضعف|(?:ب|ل)?اقصي|(?:ب|ل)?اطول) (?:ال)?(?:طول|مده|وقت)|${START}(?:الحد|الطول|المده) (?:الاقصي|القصوي)${END}`,
  // "دقيقه" is also "precise", but not in these places.
  `(?:[PN]|نهائي|نهائيه|ناتج|يكون|تكون) (?:من |في )?دقيقه${STOPS}|${START}(?:(?:ب|ل)(?:دقيقه|دقيقتين)|(?:في|خلال|حوالي|تقريبا|قرابه|نحو|بحدود|اقل من|اكثر من) دقيقه|دقيقه (?:تقريبا|علي الاكثر|علي الاقل|كحد))${END}`,
  // A quotation in the place of the value: a "61-second" TikTok, or a request that is all in quotes.
  `${START}(?:an? |be |is |last |lasts |of |lasting |exactly |make it |${LENGTH}:? |مدته |مدتها |بطول |لمده )T`,
  `[PN],? ?\\(?T|(?:^|[.!?] ?)T(?= ?(?:$|[.!?]))`,
];
interface Marked {
  readonly text: string;
  readonly durations: readonly number[];
  readonly platforms: ReadonlySet<string>;
  readonly ratios: readonly string[];
  /** Whether the text has a length that is in no clear form. */
  readonly open: boolean;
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
  // A decade is no length. One that could be 90 seconds too stays as it is and is in `OPEN`.
  text = text.replace(pattern(CERTAIN_DECADE), "Y");
  text = text.replace(
    pattern(`${START}(?:${SINGLE.map(([form], n) => `(?<x${n}>${form})`).join("|")})${END}`),
    (...match) => {
      const groups = match.at(-1) as Record<string, string | undefined>,
        index = SINGLE.findIndex((_, n) => groups[`x${n}`] !== undefined);
      if (pattern(`^${DECADE}$`, "u").test(match[0] as string)) return match[0] as string;
      durations.push(SINGLE[index]![1]({ groups } as unknown as RegExpMatchArray));
      return "D";
    },
  );
  text = text.replace(COUNT, " ").replace(/ +/g, " ").trim();
  for (const elsewhere of ELSEWHERE_LENGTH) text = text.replace(elsewhere, "X");
  const own = [...text.matchAll(/[DX]/g)].map(([mark]) => mark === "D");
  return {
    text,
    durations: durations.filter((_, n) => own[n]),
    platforms,
    ratios,
    // A number such as "45²" is another one in the normal form.
    open: OPEN.some((form) => has(text, form)) || (/\p{No}/u.test(raw) && has(text, VAGUE)),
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
    `${LEAD}${ARTICLE}${ADJECTIVES}(?:[DXY]${LONG}[ -]${ADJECTIVES})?${target(true)}${END}`,
    `${LEAD}${ARTICLE}${LISTED}D${LONG}[ -]${ADJECTIVES}${target(true)}${END}`,
    `(?:^|[.!?:] ?)(?:for|on|علي|ل) ?(?:a |my )?P${END}`,
    `${START}(?:N|[DX](?: long)?|it|this|that) (?:for|on|علي|ل) ?(?:my |our )?P${END}`,
    BETWEEN,
  ])
    ? { kind: "explicit", value: preset.id }
    : UNKNOWN;
}
function durationOf(m: Marked): ShortFormIntent["durationSeconds"] {
  const { text, durations } = m,
    named = m.platforms.size > 0;
  if (m.open) return UNCLEAR;
  if (!durations.length) {
    // The grammar has to know the language before it can say that nothing is there.
    const recognized =
      !/[^\p{Script=Latin}\p{Script=Arabic}\P{L}]/u.test(text) &&
      states(text, [`${LEAD}${ARTICLE}${ADJECTIVES}${target(named)}${END}`]);
    return recognized && !has(text, `${VAGUE}|${AMOUNT}|${DECADE}|${LIMIT}`)
      ? { kind: "none" }
      : UNKNOWN;
  }
  const [seconds] = durations,
    video = `${LEAD}${ARTICLE}${ADJECTIVES}${target(named)}`;
  if (
    new Set(durations).size !== 1 ||
    !Number.isInteger(seconds) ||
    seconds! < 1 ||
    seconds! > MAX_SECONDS ||
    has(text, LIMIT)
  )
    return UNCLEAR;
  // The length stands beside the video.
  const attached = states(text, [
      `${LEAD}${ARTICLE}${LISTED}D${LONG}[ -]${ADJECTIVES}${target(named)}${END}`,
      `${LEAD}${ARTICLE}${LISTED}D${LONG}[ -]${ADJECTIVES}N${END}(?![^.!?;]* (?:into|to an?) )`,
      `${video}${SEPARATOR}D${LONG}${FOLLOW}`,
      BETWEEN,
      ...RESULT,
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
  if (!attached && !alone()) return UNCLEAR;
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
    stated = durationSeconds.kind === "explicit" ? durationSeconds.value : null,
    // A length that the request does not state too.
    another =
      other.open ||
      other.durations.some((s) => s !== stated) ||
      (other.durations.length > 0 && has(other.text, LIMIT)),
    vague =
      durationSeconds.kind === "none" && has(other.text, `${VAGUE}|${AMOUNT}|${DECADE}|${LIMIT}`);
  return {
    platform: samePlatform ? platform : UNKNOWN,
    durationSeconds: another ? UNCLEAR : vague ? UNKNOWN : durationSeconds,
  };
}
/** What the fields of a request state. They come before the text, so the text is not read. */
export const targetIntent = ({ platform, durationUs }: RunTarget): ShortFormIntent => ({
  platform: { kind: "explicit", value: platform },
  durationSeconds: { kind: "explicit", value: Number(durationUs) / 1_000_000 },
});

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
    (field) => first[field] === second[field] || ["explicit", "none"].includes(intent[field].kind),
  );
