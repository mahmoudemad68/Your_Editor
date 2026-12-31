import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import { smooth, transitionProgress } from "../../transition.js";
import type definition from "./manifest.js";

/** The old clip stays behind the new one until that fills the frame, so no edge shows the
 * background. It is gone at the end, also behind the bars of a letterboxed clip. */
const ZoomThrough: ComponentImplementation<typeof definition> = ({ from, to, ...frame }) => {
  const progress = transitionProgress(frame),
    zoom = smooth(progress);
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <AbsoluteFill
        style={{ transform: `scale(${1 + zoom})`, opacity: Math.min(1, 4 * (1 - progress)) }}
      >
        {from}
      </AbsoluteFill>
      <AbsoluteFill
        style={{ transform: `scale(${0.5 + zoom / 2})`, opacity: Math.min(1, 1.5 * progress) }}
      >
        {to}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
export default ZoomThrough;
