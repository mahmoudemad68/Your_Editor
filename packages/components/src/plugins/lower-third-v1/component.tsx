import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const ease = Easing.out(Easing.cubic);

const LowerThird: ComponentImplementation<typeof definition> = ({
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
    /** From 0 to 1, starting a part of the entrance later. */
    entering = (late: number) =>
      ease(Math.min(1, Math.max(0, ((frame + 1) / frames(0.7) - late) / (1 - late)))),
    leaving = ease(Math.min(1, (durationInFrames - frame) / frames(0.3)));

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    const { style } = box.current!;
    for (const [wrap, least] of [
      ["normal", 3],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 6 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetHeight, lastElementChild } = box.current!,
          { scrollWidth, clientWidth } = lastElementChild!;
        if (offsetHeight <= height * 0.3 && scrollWidth <= clientWidth + 1) return;
      }
  });

  return (
    // A new element for every frame. Chrome repaints only the part that changed, and an edge there
    // could then get other gray levels, depending on the frame that the tab drew before.
    // The name gives the direction, so an Arabic one mirrors the whole layout.
    <AbsoluteFill
      key={frame}
      dir="auto"
      style={{
        ...textStyle,
        padding: `0 ${width * 0.06}px ${height * (portrait ? 0.24 : 0.12)}px`,
        justifyContent: "flex-end",
        alignItems: props.side === "start" ? "flex-start" : "flex-end",
        opacity: leaving,
      }}
    >
      <div
        ref={box}
        style={{
          display: "flex",
          maxWidth: width * (width > height ? 0.6 : 0.8),
          color: props.textColor,
          lineHeight: 1.4,
          whiteSpace: "pre-wrap",
          transform: `translateY(${(1 - leaving) * 0.5}em)`,
        }}
      >
        <div
          style={{
            flex: "none",
            width: "0.2em",
            backgroundColor: props.accentColor,
            transform: `scaleY(${entering(0)})`,
          }}
        />
        <div
          style={{
            minWidth: 0,
            // Transparent borders are padding that `scrollWidth` leaves out, so a wide word cannot enter it.
            border: "0 solid transparent",
            borderWidth: "0.4em 0.8em",
            backgroundColor: props.backgroundColor,
            opacity: entering(0.2),
          }}
        >
          <div
            style={{
              fontVariationSettings: '"wght" 700',
              position: "relative",
              top: `${(1 - entering(0.2)) * 0.5}em`,
            }}
          >
            <Text text={props.name} />
          </div>
          {props.detail !== undefined && (
            <div
              style={{
                fontSize: "0.65em",
                fontVariationSettings: '"wght" 500',
                position: "relative",
                top: `${(1 - entering(0.4)) * 0.5}em`,
                opacity: entering(0.4),
              }}
            >
              {/* Its words keep their own order, on the side of the name. */}
              <bdi>
                <Text text={props.detail} />
              </bdi>
            </div>
          )}
        </div>
      </div>
    </AbsoluteFill>
  );
};
export default LowerThird;
