import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { resolveDemoScenario } from "../../../../../../composition/workspace-mode";

export const dynamic = "force-dynamic";

/** Validates the scenario before anything streams, so an unknown scenario is a real 404. */
export default async function DemoScenarioLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ scenarioId: string }>;
}) {
  const { scenarioId } = await params;
  if (!resolveDemoScenario(scenarioId)) notFound();
  return children;
}
