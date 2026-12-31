import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import { smooth, transitionProgress } from "../../transition.js";
import type definition from "./manifest.js";

const Slide: ComponentImplementation<typeof definition> = ({
  from,
  to,
  props: { direction },
  width,
  height,
  ...frame
}) => {
  const across = direction === "left" || direction === "right",
    sign = direction === "right" || direction === "down" ? 1 : -1,
    size = across ? width : height,
    moved = Math.round(size * smooth(transitionProgress(frame))),
    at = (pixels: number) =>
      across ? `translateX(${sign * pixels}px)` : `translateY(${sign * pixels}px)`;
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {/* One pixel behind, under the new picture. A smaller output would show a line between them. */}
      <AbsoluteFill style={{ transform: at(Math.max(0, moved - 1)) }}>{from}</AbsoluteFill>
      <AbsoluteFill style={{ transform: at(moved - size) }}>{to}</AbsoluteFill>
    </AbsoluteFill>
  );
};
export default Slide;
