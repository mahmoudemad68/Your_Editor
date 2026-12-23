import { frameTime } from "@editagent/domain";
import type { MappedClip, TimelinePlan } from "./timeline-mapping.js";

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
}
/** The same sound goes on across the cut, as after a plain split, so a ramp would only add a dip. */
function continues(left: MappedClip | undefined, right: MappedClip | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.layer === right.layer &&
    left.clip.sourceId === right.clip.sourceId &&
    left.clip.outPoint === right.clip.inPoint &&
    left.from + left.durationInFrames === right.from &&
    left.volume === right.volume
  );
}
/** Every clip edge gets a ramp, except the timeline's own ends and continuous sound. */
export function timelineAudio(
  plan: TimelinePlan,
  audioSources: ReadonlySet<string>,
): { readonly samples: number; readonly parts: readonly TimelineAudioPart[] } {
  const { numerator, denominator } = plan.timing.frameRate,
    rate = { numerator: BigInt(numerator), denominator: BigInt(denominator) };
  const atFrame = (frame: number) =>
    Number(
      (BigInt(frame) * BigInt(AUDIO_RATE) * rate.denominator + rate.numerator / 2n) /
        rate.numerator,
    );
  const atTime = (us: bigint) => Number((us * BigInt(AUDIO_RATE) + 500000n) / 1000000n);
  const samples = atFrame(plan.timing.durationInFrames);
  const parts = plan.clips.flatMap((m, index): TimelineAudioPart[] => {
    const { clip } = m;
    if (clip.sourceId === null || !audioSources.has(clip.sourceId)) return [];
    const outputStart = atFrame(m.from),
      sourceStart = atTime(
        BigInt(clip.inPoint) + frameTime(BigInt(m.from), rate) - BigInt(clip.timelineStartUs),
      ),
      // Whole frames can reach past the cut; the sound does not.
      length = Math.min(
        atFrame(m.from + m.durationInFrames) - outputStart,
        atTime(BigInt(clip.outPoint)) - sourceStart,
      );
    if (length < 1) return [];
    return [
      {
        sourceId: clip.sourceId,
        sourceStart,
        outputStart,
        samples: length,
        gain: m.volume,
        rampIn: outputStart > 0 && !continues(plan.clips[index - 1], m),
        rampOut: outputStart + length < samples && !continues(m, plan.clips[index + 1]),
      },
    ];
  });
  return { samples, parts };
}
