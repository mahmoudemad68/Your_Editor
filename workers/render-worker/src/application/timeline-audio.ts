import { frameTime, type SpeechEvidence } from "@editagent/domain";
import type { MusicBedRecipe, SampleRange } from "@editagent/media-core";
import { clipVolume, type MappedClip, type TimelinePlan } from "@editagent/composition";

export const AUDIO_RATE = 48000;
/** Sound of one used clip, in samples per channel. */
export interface TimelineAudioPart {
  readonly sourceId: string;
  readonly sourceStart: number;
  readonly outputStart: number;
  readonly samples: number;
  readonly gain: number;
  readonly rampIn: boolean;
  readonly rampOut: boolean;
  /** Fades of a transition (US-403), in samples of the mix. Each replaces the ramp of its edge. */
  readonly fadeIn?: SampleRange;
  readonly fadeOut?: SampleRange;
  readonly music?: true;
  /** `gain` without the voice level of the mix; set with `voiceGainDb`. */
  readonly ownGain?: number;
}
export interface TimelineAudio {
  readonly samples: number;
  readonly parts: readonly TimelineAudioPart[];
  readonly music?: MusicBedRecipe;
  /** Voice level of the mix, unless it is 0. A loudness target can need it apart from the clips. */
  readonly voiceGainDb?: number;
}
/** The same sound goes on across the cut, as after a plain split, so a ramp would only add a dip.
 * Both the source and the timeline have to touch exactly: a gap shorter than a frame disappears
 * from the picture, but the sound would jump over it. */
function continues(left: MappedClip, right: MappedClip): boolean {
  const { clip } = left;
  return (
    left.layer === right.layer &&
    clip.sourceId === right.clip.sourceId &&
    clip.outPoint === right.clip.inPoint &&
    BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint) ===
      BigInt(right.clip.timelineStartUs) &&
    left.volume === right.volume
  );
}
const atTime = (us: bigint) => Number((us * BigInt(AUDIO_RATE) + 500000n) / 1000000n);
/** 100 ms, the shortest speech that our detector reports by default. */
const MIN_SPEECH_SAMPLES = AUDIO_RATE / 10;
/**
 * Speech of every used clip outside the music bed, at its real place in the mix. Ranges that only
 * touch stay apart, because the second voice can be quieter. A shorter rest that a cut left does
 * not: its own level says nothing.
 */
function speechRanges(
  parts: readonly TimelineAudioPart[],
  evidence: readonly SpeechEvidence[],
): SampleRange[] {
  const regions = new Map(
    evidence.map((s) => [
      s.assetId,
      s.regions.map((r) => ({
        start: Number((BigInt(r.startUs) * BigInt(AUDIO_RATE)) / 1000000n),
        end: Number((BigInt(r.endUs) * BigInt(AUDIO_RATE) + 999999n) / 1000000n),
      })),
    ]),
  );
  const found = parts
    .filter((p) => !p.music)
    .flatMap((p) =>
      (regions.get(p.sourceId) ?? []).flatMap((r) => {
        const start = Math.max(r.start, p.sourceStart),
          end = Math.min(r.end, p.sourceStart + p.samples),
          shift = p.outputStart - p.sourceStart;
        return start < end ? [{ start: start + shift, end: end + shift }] : [];
      }),
    )
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    const short = (r: SampleRange) => r.end - r.start < MIN_SPEECH_SAMPLES;
    if (
      last &&
      (range.start < last.end || (range.start === last.end && (short(last) || short(range))))
    )
      last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
/** 100 ms on each side of a cut. A longer blend of two voices is hard to follow. */
const CROSSFADE_SIDE_SAMPLES = AUDIO_RATE / 10;
/**
 * The sound of a transition between two clips that do not play on as one.
 *
 * A crossfade blends them around the cut. Each clip fills the other side with its own sound, played
 * backwards from its edge: what lies outside a clip was cut away, so it is never heard. The blend
 * also covers the part of a frame that a cut between two frames leaves silent. A dip fades each clip
 * in its own half of the transition. A clip next to one without sound fades in the same way.
 */
function withTransitions(
  parts: readonly TimelineAudioPart[],
  plan: TimelinePlan,
  partOf: ReadonlyMap<string, number>,
  samples: number,
): TimelineAudioPart[] {
  const faded = [...parts];
  for (const { fromClipId, toClipId, cutUs, durationUs, sound } of plan.transitions ?? []) {
    const [i, j] = [partOf.get(fromClipId), partOf.get(toClipId)],
      left = i === undefined ? undefined : faded[i]!,
      right = j === undefined ? undefined : faded[j]!,
      half = atTime(BigInt(durationUs) / 2n);
    if (left && right && !left.rampOut && !right.rampIn) continue;
    if (sound === "crossfade" && left && right) {
      const cut = atTime(BigInt(cutUs)),
        end = left.outputStart + left.samples,
        side = Math.min(
          ...[half, CROSSFADE_SIDE_SAMPLES, cut, samples - cut],
          // The clips themselves are long enough. A cut between two frames takes a little of them.
          ...[end + left.samples - cut, cut - left.outputStart],
          ...[cut - right.outputStart + right.samples, right.outputStart + right.samples - cut],
        ),
        range = { start: cut - side, end: cut + side };
      if (range.start >= end || range.end <= Math.max(end - 1, right.outputStart)) continue;
      faded[i!] = { ...left, rampOut: false, fadeOut: range };
      faded[j!] = { ...right, rampIn: false, fadeIn: range };
      continue;
    }
    if (left && half > 0) {
      const end = left.outputStart + left.samples;
      faded[i!] = {
        ...left,
        rampOut: false,
        fadeOut: { start: Math.max(left.outputStart, end - half), end },
      };
    }
    if (right && half > 0) {
      const start = right.outputStart;
      faded[j!] = {
        ...right,
        rampIn: false,
        fadeIn: { start, end: Math.min(start + right.samples, start + half) },
      };
    }
  }
  return faded;
}
/**
 * Every clip edge gets a ramp, except the timeline's own ends and continuous sound. Clips start on
 * whole frames, so a cut between two frames leaves up to a frame before the right clip's sound.
 * Continuous sound fills it: the left part then reaches the right part's first sample, and the
 * right part goes on at the next source sample.
 */
export function timelineAudio(
  plan: TimelinePlan,
  audioSources: ReadonlySet<string>,
): TimelineAudio {
  const { numerator, denominator } = plan.timing.frameRate,
    rate = { numerator: BigInt(numerator), denominator: BigInt(denominator) };
  const atFrame = (frame: number) =>
    Number(
      (BigInt(frame) * BigInt(AUDIO_RATE) * rate.denominator + rate.numerator / 2n) /
        rate.numerator,
    );
  const samples = atFrame(plan.timing.durationInFrames);
  const parts: TimelineAudioPart[] = [];
  const bed = plan.audioMixV1?.music,
    voiceGainDb = plan.audioMixV1?.voiceGainDb ?? 0;
  const partOf = new Map<string, number>(),
    dips = new Set(plan.transitions?.flatMap((t) => (t.sound === "dip" ? [t.toClipId] : [])) ?? []);
  let previous: MappedClip | undefined;
  for (const m of plan.clips) {
    const { clip } = m,
      music = clip.trackId === bed?.trackId;
    if (clip.sourceId === null || !audioSources.has(clip.sourceId)) continue;
    const left = parts.at(-1),
      joined =
        left !== undefined &&
        previous !== undefined &&
        !dips.has(clip.id) &&
        continues(previous, m),
      outputStart = atFrame(m.from),
      sourceStart = joined
        ? left.sourceStart + outputStart - left.outputStart
        : atTime(
            BigInt(clip.inPoint) + frameTime(BigInt(m.from), rate) - BigInt(clip.timelineStartUs),
          ),
      // Whole frames can reach past the cut; the sound does not.
      length = Math.min(
        atFrame(m.from + m.durationInFrames) - outputStart,
        atTime(BigInt(clip.outPoint)) - sourceStart,
      );
    if (length < 1) continue;
    if (joined)
      parts[parts.length - 1] = {
        ...left,
        samples: outputStart - left.outputStart,
        rampOut: false,
      };
    parts.push({
      sourceId: clip.sourceId,
      sourceStart,
      outputStart,
      samples: length,
      gain: m.volume,
      rampIn: outputStart > 0 && !joined,
      rampOut: outputStart + length < samples,
      ...(music ? { music } : voiceGainDb && bed ? { ownGain: clipVolume(clip, 0) } : {}),
    });
    partOf.set(clip.id, parts.length - 1);
    previous = m;
  }
  const faded = withTransitions(parts, plan, partOf, samples);
  if (!bed || !faded.some((p) => p.music)) return { samples, parts: faded };
  const { ducking } = bed,
    length = (us: string) => atTime(BigInt(us));
  return {
    samples,
    parts: faded,
    ...(voiceGainDb ? { voiceGainDb } : {}),
    music: {
      fadeInSamples: length(bed.fadeInUs),
      fadeOutSamples: length(bed.fadeOutUs),
      ducking: ducking && {
        separationDb: ducking.separationDb,
        attackSamples: length(ducking.attackUs),
        releaseSamples: length(ducking.releaseUs),
        speech: speechRanges(faded, ducking.speech),
      },
    },
  };
}
