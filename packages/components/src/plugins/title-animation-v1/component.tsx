import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const ease = Easing.out(Easing.cubic);

const TitleAnimation: ComponentImplementation<typeof definition> = ({
  props,
  frame,
  durationInFrames,
  frameRate,
  width,
  height,
  Text,
  textStyle,
}) => {
  const unit = Math.min(width, height) / 100;
  // A short clip still shows its text: no part of the animation is longer than a third of it.
  const frames = (seconds: number) =>
      Math.max(
        1,
        Math.min((seconds * frameRate.numerator) / frameRate.denominator, durationInFrames / 3),
      ),
    /** From 0 to 1, starting a part of the entrance later. */
    entering = (late: number) =>
      ease(Math.min(1, Math.max(0, ((frame + 1) / frames(0.9) - late) / (1 - late)))),
    leaving = Math.min(1, (durationInFrames - frame) / frames(0.3));

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    const { style } = box.current!;
    for (const [wrap, least] of [
      ["normal", 6],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 12 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetHeight, scrollWidth, clientWidth } = box.current!;
        if (offsetHeight <= height * 0.72 && scrollWidth <= clientWidth + 1) return;
      }
  });

  return (
    // A new element for every frame. Chrome repaints only the part that changed, and an edge there
    // could then get other gray levels, depending on the frame that the tab drew before.
    <AbsoluteFill key={frame} style={{ opacity: leaving }}>
      <AbsoluteFill
        style={{
          backgroundColor: props.backgroundColor,
          opacity: (props.backdropPercent / 100) * entering(0),
        }}
      />
      <AbsoluteFill
        dir="auto"
        style={{ ...textStyle, alignItems: "center", justifyContent: "center" }}
      >
        <div
          ref={box}
          style={{
            width: width * 0.84,
            color: props.textColor,
            lineHeight: 1.4,
            textAlign: "center",
            whiteSpace: "pre-wrap",
            textWrap: "balance",
          }}
        >
          {/* The title rises from behind the lower edge of its own lines. */}
          <div style={{ clipPath: entering(0) < 1 ? "inset(0)" : "none" }}>
            <div
              style={{
                fontVariationSettings: '"wght" 800',
                transform: `translateY(${(1 - entering(0)) * 100}%)`,
              }}
            >
              <Text text={props.title} />
            </div>
          </div>
          <div
            style={{
              width: "2.2em",
              height: "0.09em",
              margin: "0.25em auto",
              backgroundColor: props.accentColor,
              transform: `scaleX(${entering(0.3)})`,
            }}
          />
          {props.subtitle !== undefined && (
            <div
              style={{
                fontSize: "0.45em",
                fontVariationSettings: '"wght" 500',
                position: "relative",
                top: `${(1 - entering(0.5)) * 0.6}em`,
                opacity: entering(0.5),
              }}
            >
              {/* Its words keep their own order. */}
              <bdi>
                <Text text={props.subtitle} />
              </bdi>
            </div>
          )}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
export default TitleAnimation;
