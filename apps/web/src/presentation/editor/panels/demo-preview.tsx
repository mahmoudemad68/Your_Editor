"use client";

import type { DemoEffect, DemoPanelTimeline } from "../../../contracts/demo-panels-port";
import { clipEnd, clipStart, type TimelineClipData } from "../time";
import { usePreviewTime, type PreviewClock } from "../preview-clock";
import type { TrackLane } from "../track-model";
import { contentLanguage } from "../../text/content-language";
import { EFFECTS } from "./effects-panel";

export function demoToolLanes(
  lanes: TrackLane[],
  stored: DemoPanelTimeline,
  copyText: (label: string, values?: Record<string, string>) => string,
): TrackLane[] {
  const { effects, mix } = stored.demoPanels ?? {};
  const duration = BigInt(stored.timeline.composition.durationUs);
  const items = stored.timeline.tracks
    .flatMap((track) => track.clips)
    .flatMap((clip) =>
      EFFECTS.flatMap(({ name, initial }) => {
        const effect = effects?.[clip.id]?.[initial.kind];
        if (!effect) return [];
        const from = clipStart(clip);
        const end = clipEnd(clip);
        const effectEnd =
          effect.kind === "dissolve" ? from + BigInt(effect.durationMs) * 1000n : end;
        return [
          {
            id: `${clip.id}:${effect.kind}`,
            label: copyText("{label} · Demo", { label: copyText(name) }),
            from,
            to: effectEnd < end ? effectEnd : end,
            kind: effect.kind === "title" ? "text" : "overlay",
          },
        ];
      }),
    );
  return lanes.map((lane) => {
    if (lane.kind === "overlay" || lane.kind === "text")
      return { ...lane, items: items.filter((item) => item.kind === lane.kind) };
    if (lane.kind !== "audio" || !mix) return lane;
    return {
      ...lane,
      items: [
        ...(mix.music
          ? [
              {
                id: "demo_music",
                label: copyText("Sample music · Demo"),
                from: 0n,
                to: duration < 4_000_000n ? duration : 4_000_000n,
              },
            ]
          : []),
        ...(mix.voiceover
          ? [
              {
                id: "demo_voiceover",
                label: copyText("Sample voiceover · Demo"),
                from: 0n,
                to: duration < 3_000_000n ? duration : 3_000_000n,
              },
            ]
          : []),
      ],
    };
  });
}

export function DemoEffectOverlay({
  clock,
  clip,
  effects,
}: {
  clock: PreviewClock;
  clip: TimelineClipData;
  effects: Partial<Record<DemoEffect["kind"], DemoEffect>>;
}) {
  const now = usePreviewTime(clock);
  const from = clipStart(clip);
  if (now < from || now >= clipEnd(clip)) return null;
  const { dissolve, warm, title } = effects;
  const elapsed = now - from;
  const blend = dissolve?.kind === "dissolve" ? BigInt(dissolve.durationMs) * 1000n : 0n;
  return (
    <>
      {warm?.kind === "warm" ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-amber-700 mix-blend-soft-light"
          style={{ opacity: warm.intensity / 100 }}
          data-demo-filter
        />
      ) : null}
      {title?.kind === "title" ? (
        <p
          className="overflow-anywhere absolute start-[8%] bottom-[35%] max-w-[80%] rounded-4 bg-black/80 px-ui-8 py-ui-4 text-sm text-white"
          data-demo-title
        >
          <bdi dir="auto" lang={contentLanguage(title.text)}>
            {title.text}
          </bdi>
        </p>
      ) : null}
      {blend > elapsed ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-black"
          style={{ opacity: 1 - Number(elapsed) / Number(blend) }}
          data-demo-dissolve
        />
      ) : null}
    </>
  );
}
