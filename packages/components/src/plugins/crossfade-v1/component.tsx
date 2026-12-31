import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import { transitionProgress } from "../../transition.js";
import type definition from "./manifest.js";

/** Both pictures are added, each with its share. One above the other would let the background shine
 * through, and a letterboxed clip would show the old clip in its bars until the last frame. */
const Crossfade: ComponentImplementation<typeof definition> = ({ from, to, ...frame }) => {
  const progress = transitionProgress(frame);
  return (
    <AbsoluteFill style={{ isolation: "isolate" }}>
      <AbsoluteFill style={{ opacity: 1 - progress }}>{from}</AbsoluteFill>
      <AbsoluteFill style={{ opacity: progress, mixBlendMode: "plus-lighter" }}>{to}</AbsoluteFill>
    </AbsoluteFill>
  );
};
export default Crossfade;
