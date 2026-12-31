import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing, interpolateColors } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const PLACES = { top: "flex-start", middle: "center", bottom: "flex-end" } as const;
const rise = Easing.out(Easing.cubic);

const AnimatedText: ComponentImplementation<typeof definition> = ({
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
    portrait = height > width,
    top = height * (portrait ? 0.14 : 0.1),
    bottom = height * (portrait ? 0.24 : 0.16);
  // A short clip still shows its text: no part of the animation is longer than a third of it.
  const frames = (seconds: number) =>
      Math.max(
        1,
        Math.min((seconds * frameRate.numerator) / frameRate.denominator, durationInFrames / 3),
      ),
    leaving = Math.min(1, (durationInFrames - frame) / frames(0.3));
  // Every word keeps the white space before it, so the pieces are the exact text.
  const words = props.text.match(/\s*\S+(?:\s+$)?/gu) ?? [],
    delay = Math.min(frames(0.12), durationInFrames / 3 / words.length);

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    const { style } = box.current!;
    for (const [wrap, least] of [
      ["normal", 4],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 9 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetHeight, scrollWidth, clientWidth } = box.current!;
        if (offsetHeight <= height - top - bottom && scrollWidth <= clientWidth + 1) return;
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
        padding: `${top}px ${width * 0.08}px ${bottom}px`,
        justifyContent: PLACES[props.placement],
        opacity: leaving,
      }}
    >
      <div
        ref={box}
        style={{
          fontVariationSettings: '"wght" 700',
          lineHeight: 1.4,
          textAlign: "center",
          textShadow: "0 0.05em 0.3em rgba(0, 0, 0, 0.6)",
          whiteSpace: "pre-wrap",
          textWrap: "balance",
        }}
      >
        {words.map((word, i) => {
          const arrived = rise(Math.min(1, Math.max(0, (frame + 1 - i * delay) / frames(0.35))));
          return (
            // An inline box keeps the order of mixed Arabic and English. An inline block would not.
            <span
              key={i}
              style={{
                position: "relative",
                top: `${(1 - arrived) * 0.5}em`,
                opacity: arrived,
                color: interpolateColors(arrived, [0.5, 1], [props.accentColor, props.textColor]),
              }}
            >
              <Text text={word} />
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
export default AnimatedText;
