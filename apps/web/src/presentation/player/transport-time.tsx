"use client";

import { useEditorCopy } from "../editor/copy";
import { type PreviewClock, usePreviewTime } from "../editor/preview-clock";
import { timecode, type FrameRate } from "../editor/time";

export function TransportTime({
  clock,
  duration,
  rate,
}: {
  clock: PreviewClock;
  duration: bigint;
  rate: FrameRate;
}) {
  const copyText = useEditorCopy();
  const now = usePreviewTime(clock);
  return (
    // Visually hidden words name each value; aria-label on a plain span is not reliably read.
    // No live region: the time changes every frame while playing.
    <span className="timecode px-ui-8 text-sm" dir="ltr">
      <span className="sr-only">{copyText("Current time")} </span>
      <span data-current-time>{timecode(now, rate)}</span>
      <span aria-hidden="true"> / </span>
      <span className="sr-only">{copyText(", duration")} </span>
      <span data-duration>{timecode(duration, rate)}</span>
    </span>
  );
}
