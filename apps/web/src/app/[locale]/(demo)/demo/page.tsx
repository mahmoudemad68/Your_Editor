import { notFound } from "next/navigation";
import { demoScenarioCatalog } from "../../../../composition/workspace-mode";
import { DemoEntry } from "../../../../presentation/workspace/demo-entry";

export const dynamic = "force-dynamic";

/** Demo entry with the scenario selector. 404 unless the demo is enabled. */
export default function DemoPage() {
  const scenarios = demoScenarioCatalog();
  if (!scenarios) notFound();
  return <DemoEntry scenarios={scenarios} />;
}
