import { Timeline, frameTime, type ClipSnapshot } from "@editagent/domain";
import type { IRenderStrategy, RenderInput } from "./ports.js";
/** A renderer was asked for something it cannot show. It refuses instead of leaving it out. */
export class UnsupportedRenderFeatureError extends Error {
  constructor(readonly feature: "reframe" | "zoom") {
    super(`Unsupported render feature: ${feature}.`);
    this.name = "UnsupportedRenderFeatureError";
  }
}
/** A cut command has at most this many decoders; clips that move forward through one source share
 * one. A longer clip list than MAX_CLIPS does not fit in one filter graph. */
const MAX_DECODERS = 8,
  MAX_CLIPS = 1000;
/** Conservative supported subset. Unsupported features retain the Remotion implementation. */
export function renderEngine(input: RenderInput): "ffmpeg" | "remotion" {
  if (input.compositionId !== "TimelineV1" || input.props.timeline.captionsV1?.length)
    return "remotion";
  const t = Timeline.restore(input.props.timeline).toSnapshot();
  const active = t.tracks.filter((track) => track.clips.length > 0);
  if (
    active.length !== 1 ||
    active[0]!.kind !== "video" ||
    decoders(active[0]!.clips) > MAX_DECODERS ||
    active[0]!.clips.length > MAX_CLIPS ||
    t.sources.some((s) => s.kind !== "video")
  )
    return "remotion";
  const rate = {
    numerator: BigInt(t.composition.frameRate.numerator),
    denominator: BigInt(t.composition.frameRate.denominator),
  };
  const onGrid = (v: string) => {
    const time = BigInt(v),
      index = (time * rate.numerator + 500000n * rate.denominator) / (1000000n * rate.denominator);
    return frameTime(index, rate) === time;
  };
  if (
    active[0]!.transitions.some((tr) => tr.kind !== "cut") ||
    active[0]!.clips.some(
      (c) =>
        c.kind !== "video" ||
        c.effects.length ||
        c.opacity !== 1 ||
        c.volumeDb !== 0 ||
        !onGrid(c.timelineStartUs) ||
        !onGrid(c.inPoint) ||
        !onGrid(c.outPoint) ||
        !onGrid((BigInt(c.timelineStartUs) + BigInt(c.outPoint) - BigInt(c.inPoint)).toString()),
    )
  )
    return "remotion";
  return "ffmpeg";
}
function decoders(clips: readonly ClipSnapshot[]): number {
  if (clips.length <= MAX_DECODERS) return clips.length;
  let count = 0,
    previous: ClipSnapshot | undefined;
  for (const c of clips) {
    if (
      previous === undefined ||
      previous.sourceId !== c.sourceId ||
      BigInt(c.inPoint) < BigInt(previous.outPoint) ||
      // A gap needs a segment of its own between the two clips.
      BigInt(c.timelineStartUs) !==
        BigInt(previous.timelineStartUs) + BigInt(previous.outPoint) - BigInt(previous.inPoint)
    )
      count++;
    previous = c;
  }
  return count;
}
export class SelectingRenderStrategy implements IRenderStrategy {
  constructor(
    private readonly ffmpeg: IRenderStrategy,
    private readonly remotion: IRenderStrategy,
  ) {}
  render(...args: Parameters<IRenderStrategy["render"]>) {
    return (renderEngine(args[0]) === "ffmpeg" ? this.ffmpeg : this.remotion).render(...args);
  }
  discard(artifact: Parameters<IRenderStrategy["discard"]>[0]) {
    return this.remotion.discard(artifact);
  }
}
