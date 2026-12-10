import { RouteLoading } from "../../../../../../presentation/workspace/route-states";

/** Loading boundary below the [demoId] layout, which has already validated the identifier. */
export default function DemoEditorLoading() {
  return <RouteLoading label="Loading sample workspace" />;
}
