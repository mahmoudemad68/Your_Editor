import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import { transitionProgress } from "../../transition.js";
import type definition from "./manifest.js";

const Wipe: ComponentImplementation<typeof definition> = ({
  from,
  to,
  props,
  width,
  height,
  ...frame
}) => {
  const at = Math.round(width * transitionProgress(frame));
  return (
    <AbsoluteFill>
      {from}
      <AbsoluteFill style={{ clipPath: `inset(0 ${width - at}px 0 0)` }}>{to}</AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: at - 8,
          width: 16,
          height,
          backgroundColor: props.line,
        }}
      />
    </AbsoluteFill>
  );
};
export default Wipe;
