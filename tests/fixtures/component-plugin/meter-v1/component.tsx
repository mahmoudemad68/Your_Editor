import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const Meter: ComponentImplementation<typeof definition> = ({
  props,
  frame,
  durationInFrames,
  width,
  height,
  Text,
  textStyle,
}) => {
  const barHeight = (height * props.heightPermille) / 1000;
  return (
    <AbsoluteFill>
      <div
        style={{
          position: "absolute",
          bottom: 0,
          width,
          height: barHeight,
          backgroundColor: props.track,
        }}
      >
        <div
          style={{
            width: (width * (frame + 1)) / durationInFrames,
            height: barHeight,
            backgroundColor: props.color,
          }}
        />
      </div>
      <div
        style={{
          ...textStyle,
          position: "absolute",
          top: 0,
          left: 0,
          color: "#ffffff",
          fontSize: height / 4,
          lineHeight: 1.5,
        }}
      >
        <Text text={props.label} />
      </div>
    </AbsoluteFill>
  );
};
export default Meter;
