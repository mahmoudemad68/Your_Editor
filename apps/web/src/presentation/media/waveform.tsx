"use client";

import { useMediaCopy } from "./copy";

import { useEffect, useRef } from "react";
import type { AudioPeakView } from "../../contracts/analysis-port";
import { formatDuration } from "../media-library";

const WIDTH = 480;
const HEIGHT = 80;

/** Aggregate peaks at source timestamps so silent and missing ranges stay distinct. */
export function waveformColumns(peaks: readonly AudioPeakView[], durationUs: string | null) {
  const total = durationUs && /^[1-9][0-9]*$/.test(durationUs) ? Number(durationUs) : 0;
  if (!Number.isFinite(total) || total <= 0) return [];
  const columns = new Map<number, { minimum: number; maximum: number }>();
  for (const peak of peaks) {
    const time = Number(peak.atUs);
    if (!Number.isFinite(time) || time < 0 || time > total) continue;
    const x = Math.min(WIDTH - 1, Math.floor((time / total) * WIDTH));
    const current = columns.get(x);
    columns.set(x, {
      minimum: Math.min(current?.minimum ?? peak.minimum, peak.minimum),
      maximum: Math.max(current?.maximum ?? peak.maximum, peak.maximum),
    });
  }
  return [...columns];
}

export function Waveform({
  peaks,
  duration,
  demo,
}: {
  peaks: readonly AudioPeakView[] | undefined;
  duration: string | null;
  demo: boolean;
}) {
  const copyText = useMediaCopy();
  const canvas = useRef<HTMLCanvasElement>(null);
  const columns = peaks ? waveformColumns(peaks, duration) : [];
  const available = columns.length > 0;
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!context || !element) return;
    function draw() {
      if (!element || !context) return;
      context.clearRect(0, 0, WIDTH, HEIGHT);
      context.strokeStyle = getComputedStyle(element).color;
      context.beginPath();
      for (const [x, column] of columns) {
        context.moveTo(x + 0.5, ((1 - column.maximum) * HEIGHT) / 2);
        context.lineTo(
          x + 0.5,
          Math.max(((1 - column.minimum) * HEIGHT) / 2, ((1 - column.maximum) * HEIGHT) / 2 + 1),
        );
      }
      context.stroke();
    }
    draw();
    const observer = new MutationObserver(draw);
    observer.observe(document.documentElement, { attributeFilter: ["data-theme", "class"] });
    return () => observer.disconnect();
  }, [columns]);
  return (
    <section className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-16">
      <h2 className="font-semibold">{copyText("Audio waveform")}</h2>
      {available ? (
        <figure dir="ltr">
          <canvas
            ref={canvas}
            width={WIDTH}
            height={HEIGHT}
            aria-hidden="true"
            className="block h-ui-64 w-full rounded-6 bg-surface-sunken text-status-info-text"
          />
          <div
            aria-hidden="true"
            className="flex justify-between font-mono text-xs text-text-secondary"
          >
            <span>0:00</span>
            <span>{copyText(formatDuration(duration))}</span>
          </div>
          <figcaption className="ui-caption mt-ui-4 text-text-secondary">
            {demo
              ? copyText("Illustrative sample waveform.")
              : copyText("Source audio waveform over {duration}.", {
                  duration: copyText(formatDuration(duration)),
                })}
          </figcaption>
        </figure>
      ) : (
        <p className="ui-body text-text-secondary">{copyText("Waveform unavailable.")}</p>
      )}
    </section>
  );
}
