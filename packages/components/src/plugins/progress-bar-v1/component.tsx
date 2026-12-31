import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const ProgressBar: ComponentImplementation<typeof definition> = ({
  props,
  frame,
  durationInFrames,
  frameRate,
  width,
  height,
  Text,
  textStyle,
}) => {
  const unit = Math.min(width, height) / 100,
    portrait = height > width;
  // A short clip still shows its bar: no part of the animation is longer than a third of it.
  const frames = (seconds: number) =>
      Math.max(
        1,
        Math.min((seconds * frameRate.numerator) / frameRate.denominator, durationInFrames / 3),
      ),
    shown = Math.min(1, (frame + 1) / frames(0.3), (durationInFrames - frame) / frames(0.3)),
    // Even, because it shows time. The last frame has the final percentage.
    percent =
      props.fromPercent + ((props.toPercent - props.fromPercent) * (frame + 1)) / durationInFrames;

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    if (!box.current) return;
    const { style } = box.current;
    for (const [wrap, least] of [
      ["normal", 3],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 5 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetHeight, scrollWidth, clientWidth } = box.current;
        if (offsetHeight <= height * 0.2 && scrollWidth <= clientWidth + 1) return;
      }
  });

  return (
    // A new element for every frame. Chrome repaints only the part that changed, and an edge there
    // could then get other gray levels, depending on the frame that the tab drew before.
    <AbsoluteFill
      key={frame}
      dir={props.direction}
      style={{
        ...textStyle,
        padding: `${height * (portrait ? 0.12 : 0.07)}px ${width * 0.06}px ${height * (portrait ? 0.2 : 0.07)}px`,
        justifyContent: props.placement === "top" ? "flex-start" : "flex-end",
        gap: 1.5 * unit,
        opacity: shown,
      }}
    >
      {props.label !== undefined && (
        <div
          ref={box}
          style={{
            color: props.textColor,
            fontVariationSettings: '"wght" 600',
            lineHeight: 1.4,
            textShadow: "0 0.05em 0.3em rgba(0, 0, 0, 0.6)",
            whiteSpace: "pre-wrap",
          }}
        >
          {/* `dir="auto"` looks at the label. A given direction leaves its words in their own order. */}
          {props.direction === "auto" ? (
            <Text text={props.label} />
          ) : (
            <bdi>
              <Text text={props.label} />
            </bdi>
          )}
        </div>
      )}
      <div
        style={{
          flex: "none",
          height: 2.4 * unit,
          borderRadius: 1.2 * unit,
          backgroundColor: props.trackColor,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${percent}%`,
            height: "100%",
            borderRadius: 1.2 * unit,
            backgroundColor: props.accentColor,
          }}
        />
      </div>
    </AbsoluteFill>
  );
};
export default ProgressBar;
