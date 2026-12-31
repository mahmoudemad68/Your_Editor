/** Where B-roll supports what is said, and which footage goes there (US-413). The transcript gives the
 * moments, a search gives the footage, and all else is decided here from the arguments alone. So the
 * same request on the same evidence has one answer. Times are composition microseconds. */
import { DomainError } from "../../kernel/error.js";
import { frameTime, type FrameRate } from "../../kernel/time.js";
import { BROLL_LIMITS } from "./broll.js";
import type { BrollClip } from "./commands.js";
import {
  SENTENCE_END,
  SENTENCE_PAUSE_US,
  firstFrameFrom,
  type HighlightWord,
} from "./highlights.js";
import { REFRAME_ASPECTS, type ReframeAspect } from "./reframe.js";
import { ZOOM_UNIT, zoomWindowSize } from "./zoom.js";

/** Half open. */
export interface SourceRange {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
/** How much of the video may be covered. `light` keeps the speaker in view for most of it. */
export const BROLL_DENSITIES = Object.freeze({
  light: Object.freeze({ sharePercent: 20n, gapUs: 6_000_000n, maxClips: 4 }),
  full: Object.freeze({ sharePercent: 35n, gapUs: 3_000_000n, maxClips: BROLL_LIMITS.maxClips }),
});
export type BrollDensity = keyof typeof BROLL_DENSITIES;
/** One search each, so that a long video cannot start an unbounded number of them. */
export const MAX_BROLL_MOMENTS = 12;
export const MAX_BROLL_QUERY = 200;

const MAX_PHRASE_US = 6_000_000n;
/** The last second belongs to the speaker, or to what the video ends on. */
const TAIL_US = 1_000_000n;
/** One word is too little to say what a picture has to show. */
const MIN_KEYWORDS = 2;
const MAX_KEYWORDS = 8;
/** A still picture moves this far in while it is shown. */
const KEN_BURNS_INTENSITY = 1.12;

/** A phrase that B-roll can support, and the time that is free for it. */
export interface BrollMoment extends SourceRange {
  /** Text for the search: the words of the phrase that carry its topic. */
  readonly query: string;
}
export interface BrollMoments {
  /** The end of the hook, which no clip covers. */
  readonly hookEndUs: bigint;
  /** The most useful one first. */
  readonly moments: readonly BrollMoment[];
}
export interface BrollFootage {
  readonly assetId: string;
  readonly kind: "video" | "image";
  /** Null for a still picture. */
  readonly durationUs: bigint | null;
  readonly width: number;
  readonly height: number;
  readonly byteSize: bigint;
}
export interface BrollTarget {
  readonly width: number;
  readonly height: number;
  readonly frameRate: FrameRate;
  readonly durationUs: bigint;
  /** Stable UUIDv7 of a named part of a numbered clip. */
  readonly identify: (index: number, part: "clip" | "reframe" | "zoom") => string;
}

const least = (a: bigint, b: bigint) => (a < b ? a : b);
const most = (a: bigint, b: bigint) => (a > b ? a : b);

/** The part of a source range that a clip shows, in composition time. Null if it shows none. */
export function shownRange(
  range: SourceRange,
  clip: { readonly inPoint: bigint; readonly outPoint: bigint; readonly timelineStartUs: bigint },
): SourceRange | null {
  const startUs = most(range.startUs, clip.inPoint),
    endUs = least(range.endUs, clip.outPoint),
    shift = clip.timelineStartUs - clip.inPoint;
  return startUs < endUs ? { startUs: startUs + shift, endUs: endUs + shift } : null;
}

/** Words that say nothing about a topic. Fillers are among them. */
const STOP_WORDS = new Set(
  `a about after again all almost also always am an and any anyway are around as at back be because been
  before being but by came can cannot come comes could day did do does doing done down each else even
  ever every few first for from get gets getting give go goes going gonna good got great had has have
  having he her here him his how i if in into is it its just kind know last less let lets like little
  look lot made make makes making many may maybe me mean means might more most much must my need never
  new next no not now of off oh ok okay on once one only or other our out over own people please put
  quite really right said same say says see she should show so some something still stuff such take
  than that the their them then there these they thing things think this those three through time to
  today too two uh um until up us use used using very wanna want wants was way we well went were what
  when where which while who why will with without would yeah yes yet you your
  أن أنا أنت أنتم أو أي أيضا إذا إلا إلى إن إنه إنها احنا اللي الآن التي الذي الذين اليوم ان انا انت او اي
  ايه بس بعد بعض بين تكون تم ثم جدا حتى حيث دا دي ده دلوقتي ذلك زي شيء عشان على علي عن عند عندما غير
  فقط في فيه فيها قال قبل قد كان كانت كل كلها كما كمان كنت كيف لا لأن لان لازم لكن لم لما لماذا لن لنا
  له لها لهم لو ليس ليه ما مازال ماذا مثل مرة مع مفيش من منذ منها منه مش نحن نفس هذا هذه هل هم هنا هناك
  هو هي و وأن وفي وقد ولا ومن يا يعني يكون يمكن`
    .split(/\s+/u)
    .map(plain),
);
/** One spelling for the same word: no marks, no vowel signs, one form of each Arabic letter. */
function plain(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}ـ'’]/gu, "")
    .replace(/[أإآٱ]/gu, "ا")
    .replace(/ى/gu, "ي")
    .replace(/ة/gu, "ه")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}
/** Each once, in the order of speech. The key finds a word again and the text goes to the search. */
function keywords(words: readonly HighlightWord[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const { text } of words) {
    const key = plain(text);
    if ([...key].length < 3 || /^\p{N}+$/u.test(key) || STOP_WORDS.has(key) || found.has(key))
      continue;
    found.set(key, text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
    if (found.size === MAX_KEYWORDS) break;
  }
  return found;
}
/** A phrase ends with a sentence, at a pause, or where it is long enough to need more than one clip. */
function phrases(words: readonly HighlightWord[]): HighlightWord[][] {
  const result: HighlightWord[][] = [];
  let open: HighlightWord[] = [];
  for (const word of words) {
    const last = open.at(-1);
    if (last && last.endUs > word.startUs)
      throw new DomainError("Spoken words must be ordered and must not overlap.");
    if (
      last &&
      (SENTENCE_END.test(last.text) ||
        word.startUs - last.endUs >= SENTENCE_PAUSE_US ||
        word.endUs - open[0]!.startUs > MAX_PHRASE_US)
    ) {
      result.push(open);
      open = [];
    }
    open.push(word);
  }
  if (open.length) result.push(open);
  return result;
}
/** What is left of a range without the blocked ones. */
function free(range: SourceRange, blocked: readonly SourceRange[]): SourceRange[] {
  return blocked.reduce<SourceRange[]>(
    (parts, b) =>
      parts.flatMap((p) =>
        [
          { startUs: p.startUs, endUs: least(p.endUs, b.startUs) },
          { startUs: most(p.startUs, b.endUs), endUs: p.endUs },
        ].filter((r) => r.startUs < r.endUs),
      ),
    [range],
  );
}
/** Whole frames from the first one in the range. Null if no clip fits. */
function onFrames(range: SourceRange, rate: FrameRate): SourceRange | null {
  const first = firstFrameFrom(range.startUs, rate),
    startUs = frameTime(first, rate),
    limit = least(range.endUs, startUs + BROLL_LIMITS.maxClipUs);
  if (limit - startUs < BROLL_LIMITS.minClipUs) return null;
  const after = firstFrameFrom(limit, rate),
    end = frameTime(after, rate),
    endUs = end === limit ? end : frameTime(after - 1n, rate);
  return endUs - startUs < BROLL_LIMITS.minClipUs ? null : { startUs, endUs };
}

/**
 * The phrases that B-roll can support. The hook is the first three seconds of speech and the whole
 * first phrase, and nothing in it is a candidate. A phrase counts for more when it names more things
 * and when they come up again elsewhere in the video.
 */
export function brollMoments(
  words: readonly HighlightWord[],
  target: Pick<BrollTarget, "frameRate" | "durationUs">,
  /** Moments that have to stay visible: important faces, and other overlays. */
  blocked: readonly SourceRange[],
): BrollMoments {
  const spoken = phrases(words),
    first = spoken[0],
    hookEndUs = first
      ? most(first[0]!.startUs + BROLL_LIMITS.hookUs, first.at(-1)!.endUs)
      : BROLL_LIMITS.hookUs,
    lastUs = target.durationUs - TAIL_US,
    topics = spoken.map(keywords),
    uses = new Map<string, number>();
  for (const topic of topics)
    for (const key of topic.keys()) uses.set(key, (uses.get(key) ?? 0) + 1);
  const found = spoken.flatMap((phrase, index) => {
    const topic = topics[index]!,
      startUs = most(phrase[0]!.startUs, hookEndUs),
      endUs = least(startUs + BROLL_LIMITS.maxClipUs, lastUs);
    // It starts with what it shows: one that could only start after the phrase supports nothing.
    if (index === 0 || topic.size < MIN_KEYWORDS || startUs >= endUs) return [];
    const range = free({ startUs, endUs }, blocked)
      .filter((r) => r.startUs < phrase.at(-1)!.endUs)
      .map((r) => onFrames(r, target.frameRate))
      .find((r) => r !== null);
    if (!range) return [];
    const repeated = [...topic.keys()].filter((key) => uses.get(key)! > 1).length;
    return [{ ...range, query: queryOf(topic), weight: topic.size + repeated }];
  });
  return {
    hookEndUs,
    moments: found
      .sort((a, b) => b.weight - a.weight || (a.startUs < b.startUs ? -1 : 1))
      .slice(0, MAX_BROLL_MOMENTS)
      .map(({ startUs, endUs, query }) => ({ startUs, endUs, query })),
  };
}
function queryOf(topic: ReadonlyMap<string, string>): string {
  return [...[...topic.values()].join(" ")].slice(0, MAX_BROLL_QUERY).join("").trim();
}

export interface BrollPlacement {
  readonly footage: BrollFootage;
  readonly clip: BrollClip;
}
/**
 * Puts footage on the moments, the most useful one first. `found` has the footage of each moment, the
 * best match first. Footage in the shape of the frame comes before one that a crop would cut. Every
 * asset is shown once, and a moment without footage stays as it is.
 */
export function placeBroll(
  moments: readonly BrollMoment[],
  found: readonly (readonly BrollFootage[])[],
  density: BrollDensity,
  target: BrollTarget,
  /** Size of all files together. A render has to stage them. */
  maxBytes: bigint,
): BrollPlacement[] {
  const { sharePercent, gapUs, maxClips } = BROLL_DENSITIES[density],
    shape = Math.sign(target.width - target.height),
    placed: (SourceRange & { footage: BrollFootage })[] = [];
  let shownUs = 0n,
    bytes = 0n;
  moments.forEach((moment, index) => {
    if (placed.length === maxClips) return;
    if (placed.some((p) => moment.startUs < p.endUs + gapUs && p.startUs < moment.endUs + gapUs))
      return;
    const usable = (found[index] ?? []).flatMap((footage) => {
        if (bytes + footage.byteSize > maxBytes) return [];
        if (placed.some((p) => p.footage.assetId === footage.assetId)) return [];
        const room = footage.durationUs ?? BROLL_LIMITS.maxClipUs,
          range = onFrames(
            { startUs: moment.startUs, endUs: least(moment.endUs, moment.startUs + room) },
            target.frameRate,
          );
        return range &&
          (shownUs + range.endUs - range.startUs) * 100n <= target.durationUs * sharePercent
          ? [{ ...range, footage }]
          : [];
      }),
      choice =
        usable.find((u) => Math.sign(u.footage.width - u.footage.height) === shape) ?? usable[0];
    if (!choice) return;
    placed.push(choice);
    shownUs += choice.endUs - choice.startUs;
    bytes += choice.footage.byteSize;
  });
  return placed
    .sort((a, b) => (a.startUs < b.startUs ? -1 : 1))
    .map(({ startUs, endUs, footage }, index) => ({
      footage,
      clip: brollClip(footage, { startUs, endUs }, target, index),
    }));
}
/** The middle of the footage, which is the part that the search has looked at, filling the frame. */
function brollClip(
  { assetId, durationUs }: BrollFootage,
  { startUs, endUs }: SourceRange,
  { width, height, identify }: BrollTarget,
  index: number,
): BrollClip {
  const length = endUs - startUs,
    from = durationUs === null ? 0n : (durationUs - length) / 2n,
    inPoint = String(from),
    outPoint = String(from + length),
    // Another frame shape has no crop path. The render then shows the whole picture.
    aspect = (Object.keys(REFRAME_ASPECTS) as ReframeAspect[]).find(
      (key) => REFRAME_ASPECTS[key].width * height === REFRAME_ASPECTS[key].height * width,
    ),
    size = zoomWindowSize(KEN_BURNS_INTENSITY),
    edge = Math.floor((ZOOM_UNIT - size) / 2);
  return {
    clipId: identify(index, "clip"),
    sourceId: assetId,
    inPoint,
    outPoint,
    timelineStartUs: String(startUs),
    reframe: aspect
      ? {
          effectId: identify(index, "reframe"),
          reframe: {
            schemaVersion: "1.0.0",
            aspect,
            segments: [{ startUs: inPoint, endUs: outPoint, layout: "center", keyframes: [] }],
          },
        }
      : null,
    // The Ken Burns move of a still picture. Its position follows from the time, like every zoom.
    zoom:
      durationUs === null
        ? {
            effectId: identify(index, "zoom"),
            zoom: {
              schemaVersion: "1.0.0",
              startUs: inPoint,
              endUs: outPoint,
              easeInUs: String(length),
              easeOutUs: "0",
              easing: "linear",
              intensity: KEN_BURNS_INTENSITY,
              window: { x: edge, y: edge, size },
            },
          }
        : null,
  };
}
