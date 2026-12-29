import { frameTime } from "@editagent/domain";
import {
  CONTACT_SHEET_CELLS,
  CONTACT_SHEET_COLUMNS,
  MAX_CONTACT_SHEET_FRAMES,
  type ContactSheetReason,
} from "@editagent/schemas";
import { mapTimeline } from "@editagent/composition";
import type { TimelineInput } from "./ports.js";

/** Regular samples are this far apart, and further apart in a long video. */
const INTERVAL_US = 5000000n;
const MAX_INTERVAL_FRAMES = 32;
/** Two fixed cells. A picture is fitted into its cell and never stretched. */
const LANDSCAPE = { width: 320, pictureHeight: 180, labelHeight: 36 } as const;
const PORTRAIT = { width: 192, pictureHeight: 324, labelHeight: 36 } as const;

export interface SampledFrame {
  readonly frame: number;
  readonly timeUs: string;
  readonly reasons: readonly ContactSheetReason[];
}
export interface ContactSheetPlan {
  readonly totalFrames: number;
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  readonly cell: typeof LANDSCAPE | typeof PORTRAIT;
  readonly intervalUs: string | null;
  readonly cutPoints: number;
  readonly omittedCutPoints: number;
  readonly omittedComponents: number;
  /** In playback order, each frame once. */
  readonly frames: readonly SampledFrame[];
}
interface Sample {
  readonly frame: number;
  readonly reason: ContactSheetReason;
}

/**
 * Chooses the frames of a render's contact sheets.
 *
 * A cut point is a composition frame where a clip on a video or overlay track starts or ends. It
 * shows the frame before it and the frame at it; at the start or the end of the video only one of
 * them exists. Positions come from the canonical timeline and the composition clock, so the frame
 * rate of a source, constant or not, has no part in them. Cut points come first, then the first
 * frame of each graphics component, then regular samples. Each group is thinned evenly when it does
 * not fit in the room that is left.
 */
export function planContactSheets(
  input: TimelineInput,
  maxFrames = MAX_CONTACT_SHEET_FRAMES,
): ContactSheetPlan {
  const { clips, timing } = mapTimeline(input),
    total = timing.durationInFrames,
    rate = {
      numerator: BigInt(timing.frameRate.numerator),
      denominator: BigInt(timing.frameRate.denominator),
    },
    cutTimes = new Map<number, bigint>(),
    components: { frame: number; startUs: string }[] = [];
  for (const { clip, from, durationInFrames } of clips) {
    if (clip.kind === "video" || clip.kind === "overlay") {
      const start = BigInt(clip.timelineStartUs),
        end = start + BigInt(clip.outPoint) - BigInt(clip.inPoint);
      for (const [frame, at] of [
        [from, start],
        [from + durationInFrames, end],
      ] as const) {
        const known = cutTimes.get(frame);
        if (known === undefined || at < known) cutTimes.set(frame, at);
      }
    } else if (clip.kind === "graphics" && from < total)
      components.push({ frame: from, startUs: clip.timelineStartUs });
  }
  const chosen = new Map<number, ContactSheetReason[]>();
  /** Adds as many groups as fit, evenly spaced. Returns how many were left out. */
  const add = (groups: readonly (readonly Sample[])[]): number => {
    for (let count = groups.length; count > 0;) {
      const kept = Array.from(
          { length: count },
          (_, i) => groups[count === 1 ? 0 : Math.round((i * (groups.length - 1)) / (count - 1))]!,
        ).flat(),
        frames = new Set([...chosen.keys(), ...kept.map((sample) => sample.frame)]),
        excess = frames.size - maxFrames;
      if (excess <= 0) {
        for (const { frame, reason } of kept)
          chosen.set(frame, [...(chosen.get(frame) ?? []), reason]);
        return groups.length - count;
      }
      // A group has at most two frames, so fewer than this cannot be enough.
      count -= Math.ceil(excess / 2);
    }
    return groups.length;
  };
  const cuts = [...cutTimes]
    .sort(([a], [b]) => a - b)
    .map(([frame, at], i): Sample[] => {
      const reason = (side: "before" | "after") =>
        ({ kind: "cut", cut: i + 1, side, cutUs: String(at) }) as const;
      return [
        ...(frame > 0 ? [{ frame: frame - 1, reason: reason("before") }] : []),
        ...(frame < total ? [{ frame, reason: reason("after") }] : []),
      ];
    });
  const omittedCutPoints = add(cuts);
  const omittedComponents = add(
    components
      .sort((a, b) => a.frame - b.frame)
      .map(({ frame, startUs }, i) => [
        { frame, reason: { kind: "component", component: i + 1, startUs } },
      ]),
  );
  const intervalUs = addInterval(chosen, total, rate, maxFrames);
  return {
    totalFrames: total,
    frameRate: timing.frameRate,
    cell: timing.width >= timing.height ? LANDSCAPE : PORTRAIT,
    intervalUs: intervalUs === null ? null : String(intervalUs),
    cutPoints: cuts.length,
    omittedCutPoints,
    omittedComponents,
    frames: [...chosen]
      .sort(([a], [b]) => a - b)
      .map(([frame, reasons]) => ({
        frame,
        timeUs: String(frameTime(BigInt(frame), rate)),
        reasons,
      })),
  };
}

function addInterval(
  chosen: Map<number, ContactSheetReason[]>,
  total: number,
  rate: Parameters<typeof frameTime>[1],
  maxFrames: number,
): bigint | null {
  const room = Math.min(MAX_INTERVAL_FRAMES, maxFrames - chosen.size);
  if (room < 1) return null;
  const durationUs = frameTime(BigInt(total), rate),
    // Whole seconds, long enough for at most `room` samples from zero.
    needed = ((durationUs + BigInt(room) * 1000000n - 1n) / (BigInt(room) * 1000000n)) * 1000000n,
    interval = needed > INTERVAL_US ? needed : INTERVAL_US;
  for (let at = 0n; at < durationUs; at += interval) {
    const frame = Number(
      (at * rate.numerator + 500000n * rate.denominator) / (1000000n * rate.denominator),
    );
    if (frame < total) chosen.set(frame, [...(chosen.get(frame) ?? []), { kind: "interval" }]);
  }
  return interval;
}

/** Fixed grid: full sheets, then one with the rest. */
export function sheetFrames<T>(frames: readonly T[]) {
  const sheets: { item: T; column: number; row: number }[][] = [];
  for (let i = 0; i < frames.length; i += CONTACT_SHEET_CELLS)
    sheets.push(
      frames.slice(i, i + CONTACT_SHEET_CELLS).map((item, cell) => ({
        item,
        column: cell % CONTACT_SHEET_COLUMNS,
        row: Math.floor(cell / CONTACT_SHEET_COLUMNS),
      })),
    );
  return sheets;
}

/** The time on the composition clock, and the most important reason for the frame. */
export function frameLabel({ timeUs, reasons }: SampledFrame): [string, string] {
  const ms = BigInt(timeUs) / 1000n,
    part = (value: bigint, digits: number) => String(value).padStart(digits, "0"),
    time = `${part(ms / 3600000n, 2)}:${part((ms / 60000n) % 60n, 2)}:${part((ms / 1000n) % 60n, 2)}.${part(ms % 1000n, 3)}`,
    cuts = reasons.filter((r) => r.kind === "cut"),
    component = reasons.find((r) => r.kind === "component"),
    after = cuts.find((r) => r.side === "after"),
    before = cuts.find((r) => r.side === "before");
  if (after && before) return [time, `CUT ${after.cut} - ${before.cut}`];
  if (after ?? before) return [time, `CUT ${(after ?? before)!.cut} ${after ? "AFTER" : "BEFORE"}`];
  return [time, component ? `COMPONENT ${component.component}` : "INTERVAL"];
}
