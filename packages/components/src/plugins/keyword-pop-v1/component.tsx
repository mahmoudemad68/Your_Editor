import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing, interpolate } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const PLACES = { top: "flex-start", middle: "center", bottom: "flex-end" } as const;
/** Grows a tenth over its size and comes back. */
const pop = Easing.out(Easing.back(1.7));

const KeywordPop: ComponentImplementation<typeof definition> = ({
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
  // A short clip still shows its text: no part of the animation is longer than a third of it.
  const frames = (seconds: number) =>
      Math.max(
        1,
        Math.min((seconds * frameRate.numerator) / frameRate.denominator, durationInFrames / 3),
      ),
    entering = Math.min(1, (frame + 1) / frames(0.4)),
    leaving = Math.min(1, (durationInFrames - frame) / frames(0.15));

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    const { style } = box.current!;
    for (const [wrap, least] of [
      ["normal", 6],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 15 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetHeight, scrollWidth, clientWidth } = box.current!;
        if (offsetHeight <= height * 0.4 && scrollWidth <= clientWidth + 1) return;
      }
  });

  return (
    // A new element for every frame. Chrome repaints only the part that changed, and an edge there
    // could then get other gray levels, depending on the frame that the tab drew before.
    <AbsoluteFill
      key={frame}
      dir="auto"
      style={{
        ...textStyle,
        padding: `${height * (portrait ? 0.16 : 0.12)}px 0 ${height * (portrait ? 0.26 : 0.18)}px`,
        justifyContent: PLACES[props.placement],
        alignItems: "center",
      }}
    >
      <div
        ref={box}
        style={{
          maxWidth: width * 0.82,
          boxSizing: "border-box",
          // Transparent borders are padding that `scrollWidth` leaves out, so a wide word cannot enter it.
          border: "0 solid transparent",
          borderWidth: "0.12em 0.5em",
          borderRadius: "0.22em",
          backgroundColor: props.backgroundColor,
          color: props.textColor,
          fontVariationSettings: '"wght" 800',
          lineHeight: 1.4,
          textAlign: "center",
          whiteSpace: "pre-wrap",
          textWrap: "balance",
          opacity: Math.min(1, entering * 3) * leaving,
          transform: `scale(${interpolate(pop(entering), [0, 1], [0.5, 1]) * (0.9 + 0.1 * leaving)})`,
        }}
      >
        <Text text={props.text} />
      </div>
    </AbsoluteFill>
  );
};
export default KeywordPop;
