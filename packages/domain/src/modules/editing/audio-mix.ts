/** Audio mix (US-314): voice level, one music bed and ducking under analyzed speech.
 * Speech is stored in source time, like captions, so later cuts keep the ducking in place. */
import { DomainError } from "../../kernel/error.js";
import { uuidV7 } from "../../kernel/id.js";
import { frameTime, microseconds, type FrameRate } from "../../kernel/time.js";
import { list, numeric, object, text, unique } from "./validation.js";

export const AUDIO_MIX_LIMITS = Object.freeze({
  /** AC2: music stays at least this far below speech. */
  minSeparationDb: 12,
  maxSeparationDb: 40,
  minGainDb: -60,
  maxGainDb: 12,
  maxFadeUs: 30_000_000n,
  minRampUs: 5_000n,
  maxAttackUs: 2_000_000n,
  maxReleaseUs: 5_000_000n,
  maxSpeechSources: 16,
  /** All sources together. One serialized command with the most clips and regions stays below the
   * 65,536 characters that a tool output string can hold. */
  maxSpeechRegions: 700,
  maxMusicClips: 128,
  maxSourceUs: 1_800_000_000n,
} as const);

/** Half-open, in source microseconds. */
export interface SpeechRegion {
  startUs: string;
  endUs: string;
}
/** Detected speech of one source, bound to the analysis document it was read from. */
export interface SpeechEvidence {
  assetId: string;
  sourceSha256: string;
  documentSha256: string;
  regions: SpeechRegion[];
}
export interface Ducking {
  /** Level of the music below the speech while someone speaks. */
  separationDb: number;
  /** The music reaches its ducked level this long after it starts to fall, exactly at speech start. */
  attackUs: string;
  releaseUs: string;
  speech: SpeechEvidence[];
}
export interface MusicBed {
  trackId: string;
  gainDb: number;
  /** Fades at the two ends of the whole bed, not of its single clips. */
  fadeInUs: string;
  fadeOutUs: string;
  ducking: Ducking | null;
}
export interface AudioMixV1 {
  schemaVersion: "1.0.0";
  /** Gain of every clip outside the music track. */
  voiceGainDb: number;
  music: MusicBed | null;
}

const hash = (value: unknown): string => {
  if (typeof value !== "string" || value.length !== 64 || !/^[a-f0-9]{64}$/.test(value))
    throw new DomainError("Invalid evidence hash.");
  return value;
};
const gain = (value: unknown) =>
  numeric(value, AUDIO_MIX_LIMITS.minGainDb, AUDIO_MIX_LIMITS.maxGainDb);
function duration(value: unknown, minimum: bigint, maximum: bigint): string {
  const us = microseconds(text(value));
  if (us < minimum || us > maximum) throw new DomainError("Audio mix time is outside its bound.");
  return String(us);
}
function restoreSpeech(value: unknown): SpeechEvidence[] {
  const speech = list(value).map((item) => {
    const s = object(item, ["assetId", "sourceSha256", "documentSha256", "regions"]);
    let previous = -1n;
    const regions = list(s.regions).map((entry) => {
      const r = object(entry, ["startUs", "endUs"]),
        startUs = microseconds(text(r.startUs)),
        endUs = microseconds(text(r.endUs));
      if (startUs <= previous || endUs <= startUs || endUs > AUDIO_MIX_LIMITS.maxSourceUs)
        throw new DomainError("Speech regions must be ascending, disjoint and not adjacent.");
      previous = endUs;
      return { startUs: String(startUs), endUs: String(endUs) };
    });
    return {
      assetId: uuidV7(text(s.assetId)) as string,
      sourceSha256: hash(s.sourceSha256),
      documentSha256: hash(s.documentSha256),
      regions,
    };
  });
  unique(speech.map((s) => s.assetId));
  if (
    speech.length < 1 ||
    speech.length > AUDIO_MIX_LIMITS.maxSpeechSources ||
    speech.reduce((sum, s) => sum + s.regions.length, 0) > AUDIO_MIX_LIMITS.maxSpeechRegions
  )
    throw new DomainError("Speech evidence exceeds its explicit bound.");
  return speech;
}
export function restoreAudioMix(value: unknown): AudioMixV1 {
  const d = object(value, ["schemaVersion", "voiceGainDb", "music"]);
  if (d.schemaVersion !== "1.0.0") throw new DomainError("Unsupported audio mix version.");
  let music: MusicBed | null = null;
  if (d.music !== null) {
    const m = object(d.music, ["trackId", "gainDb", "fadeInUs", "fadeOutUs", "ducking"]);
    let ducking: Ducking | null = null;
    if (m.ducking !== null) {
      const k = object(m.ducking, ["separationDb", "attackUs", "releaseUs", "speech"]),
        { minSeparationDb, maxSeparationDb, minRampUs, maxAttackUs, maxReleaseUs } =
          AUDIO_MIX_LIMITS;
      ducking = {
        separationDb: numeric(k.separationDb, minSeparationDb, maxSeparationDb),
        attackUs: duration(k.attackUs, minRampUs, maxAttackUs),
        releaseUs: duration(k.releaseUs, minRampUs, maxReleaseUs),
        speech: restoreSpeech(k.speech),
      };
    }
    music = {
      trackId: uuidV7(text(m.trackId)) as string,
      gainDb: gain(m.gainDb),
      fadeInUs: duration(m.fadeInUs, 0n, AUDIO_MIX_LIMITS.maxFadeUs),
      fadeOutUs: duration(m.fadeOutUs, 0n, AUDIO_MIX_LIMITS.maxFadeUs),
      ducking,
    };
  }
  return { schemaVersion: "1.0.0", voiceGainDb: gain(d.voiceGainDb), music };
}

/**
 * Merges regions whose gap is shorter than `minimumGapUs`, because the music could not come back up
 * in between. If more than `limit` remain, the smallest gaps are merged as well: the music then
 * stays ducked a little longer, and speech is never left uncovered.
 */
export function mergeSpeechRegions(
  regions: readonly SpeechRegion[],
  minimumGapUs: bigint,
  limit: number,
): SpeechRegion[] {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new DomainError("Invalid region limit.");
  const sorted = regions
    .map((r) => ({ start: microseconds(r.startUs), end: microseconds(r.endUs) }))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const merge = (gapUs: bigint) => {
    const merged: { start: bigint; end: bigint }[] = [];
    for (const r of sorted) {
      const last = merged.at(-1);
      if (last && r.start - last.end <= gapUs) {
        if (r.end > last.end) last.end = r.end;
      } else merged.push({ ...r });
    }
    return merged;
  };
  let merged = merge(minimumGapUs);
  if (merged.length > limit) {
    const gaps = merged
      .slice(1)
      .map((r, i) => r.start - merged[i]!.end)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    merged = merge(gaps[merged.length - limit - 1]!);
  }
  return merged.map((r) => ({ startUs: String(r.start), endUs: String(r.end) }));
}

export interface MusicClip {
  clipId: string;
  inPoint: string;
  outPoint: string;
  timelineStartUs: string;
}
export interface MusicPlacement {
  /** Used part of the music source. */
  readonly sourceStartUs: bigint;
  readonly sourceEndUs: bigint;
  /** Where the bed lies on the timeline. It is trimmed at `endUs`. */
  readonly startUs: bigint;
  readonly endUs: bigint;
  /** Repeat the source until `endUs`; otherwise it plays once and can end earlier. */
  readonly loop: boolean;
  readonly frameRate: FrameRate;
  /** Stable UUIDv7 of the numbered clip. */
  readonly identify: (index: number) => string;
}
/**
 * Clips of a music bed. Repetitions have a whole number of frames, so each one starts on a frame
 * and no part of a frame is silent between two of them.
 */
export function planMusicClips(p: MusicPlacement): MusicClip[] {
  const available = p.sourceEndUs - p.sourceStartUs,
    wanted = p.endUs - p.startUs;
  if (p.sourceStartUs < 0n || p.startUs < 0n || available <= 0n || wanted <= 0n)
    throw new DomainError("Music needs a positive source range and placement.");
  const at = (start: bigint, length: bigint, index: number): MusicClip => ({
    clipId: p.identify(index),
    inPoint: String(p.sourceStartUs),
    outPoint: String(p.sourceStartUs + length),
    timelineStartUs: String(start),
  });
  if (!p.loop || available >= wanted)
    return [at(p.startUs, available < wanted ? available : wanted, 0)];
  const frames = (available * p.frameRate.numerator) / (1_000_000n * p.frameRate.denominator);
  // The rounded frame clock can be a microsecond longer than the exact one.
  const period = frameTime(frames, p.frameRate) > available ? frames - 1n : frames;
  if (period < 1n) throw new DomainError("The music is shorter than a frame.");
  const clips: MusicClip[] = [];
  for (let n = 0; ; n++) {
    const start = p.startUs + frameTime(BigInt(n) * period, p.frameRate);
    if (start >= p.endUs) return clips;
    if (n === AUDIO_MIX_LIMITS.maxMusicClips)
      throw new DomainError("The music is too short to fill this length.");
    const next = p.startUs + frameTime(BigInt(n + 1) * period, p.frameRate),
      length = (next < p.endUs ? next : p.endUs) - start;
    // Rounding again: never read past the used range.
    clips.push(at(start, length < available ? length : available, n));
  }
}
