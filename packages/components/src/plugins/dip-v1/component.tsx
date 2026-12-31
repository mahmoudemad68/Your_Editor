import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import { transitionProgress } from "../../transition.js";
import type definition from "./manifest.js";

/** The part of each half in which the color comes or goes. The rest shows the color alone, so even a
 * short dip has a frame of it and never shows the cut. */
const RAMP = 0.8;
const Dip: ComponentImplementation<typeof definition> = ({ from, to, props, ...frame }) => {
  const progress = transitionProgress(frame),
    fromEdge = 2 * Math.min(progress, 1 - progress);
  return (
    <AbsoluteFill>
      {progress < 0.5 ? from : to}
      <AbsoluteFill
        style={{ backgroundColor: props.color, opacity: Math.min(1, fromEdge / RAMP) }}
      />
    </AbsoluteFill>
  );
};
export default Dip;
