/** The cleanup stage of a short-form run (US-308) on the range removal tool of US-309. Trusted code
 * proposes the ranges from the pinned transcript. The model has no part in it, and silence is
 * never proposed: a cut that is mostly silence is dropped, as in every other plan. */
import {
  DomainError,
  applyCommand,
  createUuidV7,
  fitCaptionWords,
  highlightTolerance,
  proposeRangeRemoval,
  retainedCaptionWords,
  segmentCaptionWords,
  type CaptionTrackV1,
  type CaptionWordV1,
  type Timeline,
} from "@editagent/domain";
import type { SkippedStage } from "@editagent/schemas";
import { createHash } from "node:crypto";
import { hasSilentCut, hasSilenceEvidence, type ContextFacts } from "./planning.js";

/** The word lists below hold sounds of English and Arabic speech. "um" is a word in Portuguese and
 * in German, so a transcript in another language, or without one, is left alone. */
const CLEANUP_LANGUAGES = new Set(["en", "ar"]);
/** Sounds only. Words that can carry meaning stay: "er", "mm", "like", "يعني", "آه", and "أمم",
 * which is also the plural of "nation". */
const HESITATION = /^(?:u+m+|u+h+|u+h+m+|e+r+m+|h+m{2,}|[اإأآ]?م{3,})$/iu;
export const isHesitation = (text: string): boolean =>
  HESITATION.test(text.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""));
/** No cut may leave a shorter piece. It keeps room for a caption and for a cut to be seen. */
const MINIMUM_CLIP_US = 1_000_000n;
const MAX_RANGES = 100;

/** Why the stage cannot run at all. Known from the frozen context, before any edit. */
export function cleanupUnavailable(
  assetId: string,
  facts: ContextFacts,
): "evidence_unavailable" | "language_unsupported" | null {
  if (!hasSilenceEvidence(assetId, facts)) return "evidence_unavailable";
  const language = facts.untrustedData.selection.transcript.find(
    (t) => t.assetId === assetId,
  )?.documentLanguage;
  return language && CLEANUP_LANGUAGES.has(language.split("-")[0]!) ? null : "language_unsupported";
}
export interface CleanupProposal {
  readonly clipId: string;
  readonly ranges: readonly { startUs: string; endUs: string; source: "filler" }[];
  readonly paddingUs: "0";
  readonly minimumClipUs: string;
}
type Outcome = Extract<SkippedStage["reason"], "nothing_to_remove" | "length_limit">;
/** The hesitations to cut from one clip, or why there are none left to cut. The tool cuts one clip
 * per call, so the loop asks again after each commit and the answer needs no stored state. */
export function proposeCleanup(
  timeline: Timeline,
  request: {
    readonly assetId: string;
    readonly words: readonly CaptionWordV1[];
    readonly facts: ContextFacts;
    readonly targetUs: bigint;
    /** Limits of the captions that a later stage adds, or null without that stage. */
    readonly captions: CaptionTrackV1["rules"] | null;
  },
): CleanupProposal | Outcome {
  const { assetId, facts, captions } = request,
    { minUs } = highlightTolerance(request.targetUs),
    clips = clipsOf(timeline, assetId),
    kept = retainedCaptionWords(
      request.words,
      clips.map((c) => ({ startUs: c.inPoint, endUs: c.outPoint })),
    ),
    words = request.words.map((w) => ({
      text: w.text,
      startUs: BigInt(w.startUs),
      endUs: BigInt(w.endUs),
    })),
    hesitations = words.filter((w) => isHesitation(w.text));
  if (!hesitations.length) return "nothing_to_remove";
  const readable = (t: Timeline) =>
    captions === null || clipsOf(t, assetId).every((c) => captionsFit(kept, c, captions));
  const before = readable(timeline);
  let limited = false;
  for (const clip of clips) {
    let ranges = hesitations
      .filter((w) => w.startUs >= clip.inPoint && w.endUs <= clip.outPoint)
      .slice(0, MAX_RANGES)
      .map(({ startUs, endUs }) => ({ startUs, endUs, source: "filler" as const }));
    // Each round gives up at least one range, so this ends.
    while (ranges.length) {
      let command;
      try {
        command = proposeRangeRemoval(timeline, {
          commandId: stable("command"),
          clipId: clip.id,
          ranges,
          words,
          paddingUs: 0n,
          minimumClipUs: MINIMUM_CLIP_US,
          identify: stable,
        });
      } catch (error) {
        if (error instanceof DomainError) break;
        throw error;
      }
      if (command.type !== "RemoveRanges") break;
      const toSource = clip.inPoint - clip.timelineStartUs,
        { removals, skipped } = command.payload;
      const drop = new Set(skipped.map((r) => r.startUs));
      for (const cut of removals)
        if (
          hasSilentCut(
            [
              {
                startUs: BigInt(cut.startUs) + toSource,
                endUs: BigInt(cut.endUs) + toSource,
              },
            ],
            assetId,
            facts,
          )
        )
          cut.requested.forEach((r) => drop.add(r.startUs));
      if (drop.size) {
        ranges = ranges.filter((r) => !drop.has(String(r.startUs)));
        continue;
      }
      const result = applyCommand(timeline, command).timeline;
      if (result.composition.durationUs < minUs) limited = true;
      else if (!before || readable(result))
        return {
          clipId: clip.id,
          ranges: ranges.map((r) => ({
            startUs: String(r.startUs),
            endUs: String(r.endUs),
            source: r.source,
          })),
          paddingUs: "0",
          minimumClipUs: String(MINIMUM_CLIP_US),
        };
      ranges = ranges.slice(0, -1);
    }
  }
  return limited ? "length_limit" : "nothing_to_remove";
}
const clipsOf = (timeline: Timeline, assetId: string) =>
  timeline.tracks
    .flatMap((t) => t.clips)
    .filter((c) => c.kind === "video" && c.sourceId === assetId);
/** The reflow that the caption projection falls back to, so a cut never costs the captions. */
function captionsFit(
  words: readonly CaptionWordV1[],
  clip: { readonly inPoint: bigint; readonly outPoint: bigint },
  rules: CaptionTrackV1["rules"],
): boolean {
  const kept = retainedCaptionWords(words, [{ startUs: clip.inPoint, endUs: clip.outPoint }]);
  if (!kept.length) return true;
  try {
    segmentCaptionWords(
      fitCaptionWords(kept, rules.maxCharacters),
      String(clip.outPoint),
      rules,
      String(clip.inPoint),
    );
    return true;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}
/** Identities of the simulation only. The tool derives the real ones from its execution. */
const stable = (label: string) =>
  createUuidV7(0, createHash("sha256").update(`cleanup:${label}`).digest().subarray(0, 10));
