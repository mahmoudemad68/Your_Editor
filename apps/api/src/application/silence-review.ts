/**
 * US-223, creator-reviewed mode: derives the silences a creator may confirm, and the one
 * RemoveRanges command for the ones they did. It is not automatic removal. CP2 stays NOT_MET and
 * `assertSafeAutomaticSilenceRemoval` still refuses every automatic caller. Nothing here is a
 * tool, so no agent run can reach it. Half-open integer microseconds only.
 */
import {
  ACOUSTIC_SILENCE_PRODUCER,
  SILENCE_WORD_PADDING_US,
  configurationHash,
  type AnalysisDocument,
} from "@editagent/analysis-core";
import {
  DomainError,
  MAX_RANGE_REMOVALS,
  proposeRangeRemoval,
  type Clip,
  type EditCommand,
  type MediaAssetId,
  type Timeline,
} from "@editagent/domain";
import { contentHash, fragmentId } from "@editagent/tool-sdk";
import type { StoredTimeline } from "./timeline-editor.js";

/** Sound kept at each end of a silence and around speech. It never goes below the CP2 word padding. */
export const MIN_SILENCE_PADDING_US = SILENCE_WORD_PADDING_US;
export const DEFAULT_SILENCE_PADDING_US = 100_000n;
export const MAX_SILENCE_PADDING_US = 1_000_000n;
/** A shorter silence, after padding, is not worth a jump cut. */
const MINIMUM_CUT_US = 100_000n;
/** No piece that a cut leaves behind may be shorter. It is the lowest value that US-309 allows, so a
 * word with its padding is always long enough and a silence beside a short word is not lost. */
const MINIMUM_KEPT_CLIP_US = 100_000n;

const CONFLICTS = {
  stale_proposal: "The timeline or its analysis changed. Review the silences again.",
  request_reused: "This request identity already belongs to another edit.",
  analysis_unavailable: "The analysis of this video is not available.",
  silence_not_measured: "Silence has not been measured for this video.",
  transcript_unavailable: "A completed transcript is needed to protect speech.",
  not_undoable: "Only your own edit can be undone, while it is the latest change of the timeline.",
} as const;
export type SilenceConflictCode = keyof typeof CONFLICTS;
/** A 409 with a closed code, so the client can tell a stale review from missing analysis. */
export class SilenceReviewConflict extends Error {
  constructor(readonly code: SilenceConflictCode) {
    super(CONFLICTS[code]);
  }
}

/**
 * Pins a review to one stored analysis. It is the value `contentHash` gives, without its 1 MiB and
 * 100,000 value limits: the document is written by our own workers, its schema bounds it, and the
 * audio measurements alone pass 1 MiB before 15 minutes. Validate the document first.
 */
export const analysisHash = (document: unknown): string => configurationHash(document);

interface Span {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface SilenceEvidence {
  readonly document: AnalysisDocument;
  readonly sourceSha256: string;
  /** Hash of the stored document, as every other pinned analysis uses it. */
  readonly analysisSha256: string;
}
export interface ProposedSilenceCut {
  /** Binds the cut to its timeline version, analysis, clip and padding. */
  readonly id: string;
  /** What the edit removes, in composition time before any cut has rippled. */
  readonly timeline: Span;
  /** The same cut in the source media. */
  readonly source: Span;
  /** The measured silence that contains the cut, in the source media. */
  readonly silence: Span;
  /** Loudest measured level inside the cut, or null without a measurement. */
  readonly loudestRmsDbfs: number | null;
}
export interface SilenceReview {
  readonly cuts: readonly ProposedSilenceCut[];
  /** Later silences of the clip that do not fit one edit. */
  readonly remaining: number;
}
interface Candidate extends Span {
  readonly silence: Span;
}

export function silencePadding(value: string | undefined): bigint {
  if (value === undefined) return DEFAULT_SILENCE_PADDING_US;
  const padding = BigInt(value);
  if (padding < MIN_SILENCE_PADDING_US || padding > MAX_SILENCE_PADDING_US)
    throw new DomainError(
      `The padding must be ${MIN_SILENCE_PADDING_US} to ${MAX_SILENCE_PADDING_US} microseconds.`,
    );
  return padding;
}

/** One RemoveRanges command cuts one clip, so a review covers one clip. */
export function silenceClip(timeline: Timeline, id: string): Clip & { sourceId: MediaAssetId } {
  const clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
  if (!clip?.sourceId || clip.kind !== "video")
    throw new DomainError("Silence review needs a video clip of this timeline.");
  return clip as Clip & { sourceId: MediaAssetId };
}

const spans = (ranges: readonly { startUs: string; endUs: string }[]): Span[] =>
  ranges.map((r) => ({ startUs: BigInt(r.startUs), endUs: BigInt(r.endUs) }));

/** The measurements a cut rests on. The rules are those of the automatic boundary: silence from
 * the acoustic producer only, and a completed transcript to protect. */
function measured(document: AnalysisDocument) {
  const { audio, transcript } = document.sections;
  if (
    audio.status !== "completed" ||
    audio.provenance.analyzer !== ACOUSTIC_SILENCE_PRODUCER.analyzer ||
    audio.provenance.analyzerVersion !== ACOUSTIC_SILENCE_PRODUCER.analyzerVersion ||
    !audio.data.silence
  )
    throw new SilenceReviewConflict("silence_not_measured");
  if (transcript.status !== "completed") throw new SilenceReviewConflict("transcript_unavailable");
  return {
    silence: spans(audio.data.silence),
    speech: spans([
      ...transcript.data.segments.flatMap((s) => s.words),
      ...(audio.data.speech?.speechRegions ?? []),
    ]).sort((a, b) => (a.startUs < b.startUs ? -1 : a.startUs > b.startUs ? 1 : 0)),
    energy: audio.data.energyCurve ?? [],
  };
}

/** Words and speech regions with their padding, joined where they touch. `speech` is ordered. */
function protectedSpans(speech: readonly Span[], padding: bigint): Span[] {
  const result: Span[] = [];
  for (const s of speech) {
    const startUs = s.startUs - padding,
      endUs = s.endUs + padding,
      last = result.at(-1);
    if (last && startUs <= last.endUs) {
      if (endUs > last.endUs) result[result.length - 1] = { startUs: last.startUs, endUs };
    } else result.push({ startUs, endUs });
  }
  return result;
}

/** What is left of each silence inside the clip once padding and speech are taken away. */
function candidates(
  silence: readonly Span[],
  guarded: readonly Span[],
  clip: { readonly inPoint: bigint; readonly outPoint: bigint },
  padding: bigint,
): Candidate[] {
  const result: Candidate[] = [];
  // A cut close to a clip edge keeps enough of the clip there, or the planner would drop it whole.
  const afterStart = (time: bigint) =>
      time > clip.inPoint && time < clip.inPoint + MINIMUM_KEPT_CLIP_US
        ? clip.inPoint + MINIMUM_KEPT_CLIP_US
        : time,
    beforeEnd = (time: bigint) =>
      time < clip.outPoint && time > clip.outPoint - MINIMUM_KEPT_CLIP_US
        ? clip.outPoint - MINIMUM_KEPT_CLIP_US
        : time;
  let first = 0;
  for (const s of silence) {
    // At a clip edge there is no kept sound to pad. Speech beyond the edge stays guarded.
    const startUs = s.startUs <= clip.inPoint ? clip.inPoint : s.startUs + padding,
      endUs = s.endUs >= clip.outPoint ? clip.outPoint : s.endUs - padding;
    if (startUs >= endUs) continue;
    const add = (piece: Span) => {
      const from = afterStart(piece.startUs),
        to = beforeEnd(piece.endUs);
      if (to - from >= MINIMUM_CUT_US) result.push({ startUs: from, endUs: to, silence: s });
    };
    while (guarded[first] && guarded[first]!.endUs <= startUs) first++;
    let cursor = startUs;
    for (let i = first; guarded[i] && guarded[i]!.startUs < endUs; i++) {
      add({ startUs: cursor, endUs: guarded[i]!.startUs });
      cursor = guarded[i]!.endUs;
    }
    add({ startUs: cursor, endUs });
  }
  return result;
}

/** The existing US-309 planner and command. It snaps cuts inward to frames and drops a cut that
 * leaves a fragment. The ranges are padded already, and no word evidence is passed: with it the
 * planner may absorb a short sound between two cuts, which the creator has not seen. */
const removeRanges = (
  timeline: Timeline,
  clipId: string,
  ranges: readonly Span[],
  commandId: string,
) => {
  const command = proposeRangeRemoval(timeline, {
    commandId,
    clipId,
    ranges: ranges.map((r) => ({ startUs: r.startUs, endUs: r.endUs, source: "silence" })),
    words: null,
    paddingUs: 0n,
    minimumClipUs: MINIMUM_KEPT_CLIP_US,
    identify: (label) => fragmentId(commandId, label),
  });
  if (command.type !== "RemoveRanges") throw new Error("Unexpected range removal command.");
  return command;
};

/** Last check on the frames that will really go, independent of how they were planned. */
function assertCutsAreSilent(
  cuts: readonly Span[],
  silence: readonly Span[],
  guarded: readonly Span[],
): void {
  for (const cut of cuts)
    if (
      !silence.some((s) => s.startUs <= cut.startUs && cut.endUs <= s.endUs) ||
      guarded.some((g) => g.startUs < cut.endUs && cut.startUs < g.endUs)
    )
      throw new Error("A planned silence cut reaches into sound that must be kept.");
}

function review(
  stored: StoredTimeline,
  clipId: string,
  paddingUs: bigint,
  evidence: SilenceEvidence | null,
) {
  const { timeline } = stored,
    clip = silenceClip(timeline, clipId),
    source = timeline.sources.find((s) => s.id === clip.sourceId);
  if (!evidence || evidence.document.source.durationUs !== String(source?.durationUs))
    throw new SilenceReviewConflict("analysis_unavailable");
  const { silence, speech, energy } = measured(evidence.document),
    guarded = protectedSpans(speech, paddingUs),
    found = candidates(silence, guarded, clip, paddingUs),
    // In time order, so the silences left over are together in the last piece of the clip.
    offered = found.slice(0, MAX_RANGE_REMOVALS),
    offset = clip.timelineStartUs - clip.inPoint;
  let removals: ReturnType<typeof removeRanges>["payload"]["removals"] = [];
  if (offered.length)
    try {
      // Only the cuts are used here, so the clip's own identity stands in for a command identity.
      removals = removeRanges(timeline, clip.id, offered, clip.id).payload.removals;
    } catch (error) {
      // The planner refuses when no cut leaves usable clips, such as in a silent clip.
      if (!(error instanceof DomainError)) throw error;
    }
  const planned = removals.map((removal) => {
    const cut = spans([removal])[0]!,
      candidate = offered.find((c) => String(c.startUs) === removal.requested[0]!.startUs);
    if (!candidate || removal.requested.length !== 1)
      throw new Error("A silence cut must come from exactly one silence.");
    return {
      candidate,
      timeline: cut,
      source: { startUs: cut.startUs - offset, endUs: cut.endUs - offset },
    };
  });
  assertCutsAreSilent(
    planned.map((p) => p.source),
    silence,
    guarded,
  );
  const loudest: (number | null)[] = planned.map(() => null);
  let at = 0;
  for (const point of energy) {
    const time = BigInt(point.atUs);
    while (planned[at] && planned[at]!.source.endUs <= time) at++;
    if (!planned[at]) break;
    if (time >= planned[at]!.source.startUs)
      loudest[at] = Math.max(loudest[at] ?? -Infinity, point.rmsDbfs);
  }
  return {
    clip,
    silence,
    guarded,
    remaining: found.length - offered.length,
    cuts: planned.map((p, index) => ({
      candidate: p.candidate,
      proposed: {
        id: contentHash({
          kind: "reviewed-silence-cut-v1",
          timelineId: timeline.id,
          stateSha256: stored.stateSha256,
          analysisSha256: evidence.analysisSha256,
          clipId: clip.id,
          paddingUs: String(paddingUs),
          startUs: String(p.timeline.startUs),
          endUs: String(p.timeline.endUs),
        }),
        timeline: p.timeline,
        source: p.source,
        silence: p.candidate.silence,
        loudestRmsDbfs: loudest[index]!,
      },
    })),
  };
}

/** Deterministic: the same timeline version, analysis, clip and padding give the same cuts and IDs. */
export function reviewSilence(...args: Parameters<typeof review>): SilenceReview {
  const { cuts, remaining } = review(...args);
  return { cuts: cuts.map((c) => c.proposed), remaining };
}

/**
 * The single undoable command for the confirmed cuts. Everything is derived again from the
 * timeline and the analysis; the caller supplies IDs only, and an ID that this derivation does not
 * give is refused. The result removes exactly the confirmed cuts or nothing.
 */
export function confirmSilence(
  stored: StoredTimeline,
  clipId: string,
  paddingUs: bigint,
  evidence: SilenceEvidence | null,
  confirmedIds: readonly string[],
  commandId: string,
): { command: EditCommand; cuts: readonly ProposedSilenceCut[] } {
  const derived = review(stored, clipId, paddingUs, evidence),
    wanted = new Set(confirmedIds),
    chosen = derived.cuts.filter((c) => wanted.has(c.proposed.id));
  if (!chosen.length || wanted.size !== confirmedIds.length || chosen.length !== wanted.size)
    throw new DomainError("Every confirmed silence has to come from the current proposal.");
  const command = removeRanges(
      stored.timeline,
      clipId,
      chosen.map((c) => c.candidate),
      commandId,
    ),
    cuts = chosen.map((c) => c.proposed),
    removed = spans(command.payload.removals),
    offset = derived.clip.timelineStartUs - derived.clip.inPoint;
  if (
    command.payload.skipped.length ||
    removed.length !== cuts.length ||
    removed.some(
      (r, i) => r.startUs !== cuts[i]!.timeline.startUs || r.endUs !== cuts[i]!.timeline.endUs,
    )
  )
    throw new Error("The edit differs from the silences the creator confirmed.");
  assertCutsAreSilent(
    removed.map((r) => ({ startUs: r.startUs - offset, endUs: r.endUs - offset })),
    derived.silence,
    derived.guarded,
  );
  return { command, cuts };
}
