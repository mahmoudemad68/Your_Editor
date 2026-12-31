import { AbsoluteFill } from "remotion";
import type { ComponentImplementation } from "../../factory.js";
import type definition from "./manifest.js";

const Solid: ComponentImplementation<typeof definition> = ({ props }) => (
  <AbsoluteFill style={{ backgroundColor: props.color }} />
);
export default Solid;
