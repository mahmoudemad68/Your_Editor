import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const ease = Easing.out(Easing.cubic);
const clamp = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));

const Callout: ComponentImplementation<typeof definition> = ({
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
    margin = 4 * unit,
    arrow = props.shape === "arrow";
  // A short clip still shows its text: no part of the animation is longer than a third of it.
  const frames = (seconds: number) =>
      Math.max(
        1,
        Math.min((seconds * frameRate.numerator) / frameRate.denominator, durationInFrames / 3),
      ),
    first = ease(Math.min(1, (frame + 1) / frames(0.4))),
    second = ease(clamp((frame + 1 - frames(0.4)) / frames(0.4), 0, 1)),
    leaving = Math.min(1, (durationInFrames - frame) / frames(0.3));
  // The arrow leaves its text, and the text of a box comes when the box is there.
  const [label, drawn] = arrow ? [first, second] : [second, first];

  const x = (width * props.xPermille) / 1000,
    y = (height * props.yPermille) / 1000,
    // The text is on the side with more room.
    above = y >= height / 2,
    boxWidth = (width * (props.boxWidthPermille ?? 300)) / 1000,
    boxHeight = (height * (props.boxHeightPermille ?? 300)) / 1000,
    left = Math.max(margin, x - boxWidth / 2),
    right = Math.min(width - margin, x + boxWidth / 2),
    top = Math.max(margin, y - boxHeight / 2),
    bottom = Math.min(height - margin, y + boxHeight / 2);
  /** The side of the text that faces the place. */
  const edge = arrow ? y + (above ? -14 : 14) * unit : above ? top - 2 * unit : bottom + 2 * unit,
    room = above ? edge - margin : height - margin - edge,
    tip = edge + (y - edge) * drawn,
    /** Where the head of the arrow ends and its line starts. The line begins behind the text. */
    neck = tip + (above ? -4 : 4) * unit,
    tail = Math[above ? "min" : "max"](edge, neck);

  const box = useRef<HTMLDivElement>(null);
  // The largest size at which the text fits, in any font. A word is broken only as the last resort.
  useLayoutEffect(() => {
    const { style } = box.current!;
    for (const [wrap, least] of [
      ["normal", 3],
      ["anywhere", 0.4],
    ] as const)
      for (let size = 5.5 * unit; size > least * unit; size *= 0.95) {
        style.overflowWrap = wrap;
        style.fontSize = `${size}px`;
        const { offsetWidth, offsetHeight, scrollWidth, clientWidth } = box.current!;
        // Over or under the place, inside the margins, so the arrow always starts at the text.
        style.left = `${clamp(x - offsetWidth / 2, margin, width - margin - offsetWidth)}px`;
        if (offsetHeight <= room && scrollWidth <= clientWidth + 1) return;
      }
  });

  return (
    // A new element for every frame. Chrome repaints only the part that changed, and an edge there
    // could then get other gray levels, depending on the frame that the tab drew before.
    // Positions are those of the picture, so the direction of the text does not mirror them.
    <AbsoluteFill key={frame} dir="ltr" style={{ ...textStyle, opacity: leaving }}>
      {/* The preview resets every presentation attribute (`fill`, `width`, `d`), so there is none. */}
      <svg viewBox={`0 0 ${width} ${height}`} style={{ position: "absolute", width, height }}>
        {arrow ? (
          drawn > 0 && (
            <polygon
              points={[
                [x, tip],
                [x - 2.4 * unit, neck],
                [x - 0.6 * unit, neck],
                [x - 0.6 * unit, tail],
                [x + 0.6 * unit, tail],
                [x + 0.6 * unit, neck],
                [x + 2.4 * unit, neck],
              ].join(" ")}
              style={{ fill: props.accentColor }}
            />
          )
        ) : (
          <polygon
            points={`${left},${top} ${right},${top} ${right},${bottom} ${left},${bottom}`}
            pathLength={1}
            style={{
              fill: "none",
              stroke: props.accentColor,
              strokeWidth: unit,
              strokeLinejoin: "round",
              strokeDasharray: 1,
              strokeDashoffset: 1 - drawn,
            }}
          />
        )}
      </svg>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          ...(above ? { bottom: height - edge } : { top: edge }),
          display: "flex",
        }}
      >
        <div
          ref={box}
          dir="auto"
          style={{
            position: "relative",
            maxWidth: width * (width > height ? 0.5 : 0.8),
            boxSizing: "border-box",
            // Transparent borders are padding that `scrollWidth` leaves out, so a wide word cannot enter it.
            border: "0 solid transparent",
            borderWidth: "0.35em 0.7em",
            borderRadius: "0.35em",
            backgroundColor: props.backgroundColor,
            color: props.textColor,
            fontVariationSettings: '"wght" 600',
            lineHeight: 1.4,
            textAlign: "center",
            whiteSpace: "pre-wrap",
            textWrap: "balance",
            opacity: label,
            transform: `translateY(${(1 - label) * (above ? 0.6 : -0.6)}em)`,
          }}
        >
          <Text text={props.text} />
        </div>
      </div>
    </AbsoluteFill>
  );
};
export default Callout;
