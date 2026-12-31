import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const Title: ComponentImplementation<typeof definition> = ({ props, Text, textStyle }) => (
  <AbsoluteFill
    style={{
      backgroundColor: props.background,
      color: props.color,
      ...textStyle,
      fontSize: props.fontSize,
      alignItems: "center",
      justifyContent: "center",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
    }}
  >
    <Text text={props.text} />
  </AbsoluteFill>
);
export default Title;
