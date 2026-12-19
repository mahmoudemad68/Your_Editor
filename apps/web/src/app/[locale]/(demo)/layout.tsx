import { metadataCopyFor } from "../../../presentation/route-metadata-copy";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DemoSampleProjectHost } from "../../../composition/demo-workspace-client";
import { demoScenarioCatalog } from "../../../composition/workspace-mode";
import { SkipLink } from "../../../presentation/ui/skip-link";
import { DemoBanner } from "../../../presentation/workspace/demo-banner";

// The flag is read per request on the server, never baked in at build time.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return {
    title: metadataCopyFor(locale).demo,
    robots: { index: false, follow: false },
  };
}

/**
 * Isolated demo route group. When EDITAGENT_DEMO_MODE is not exactly `enabled`, every demo
 * route resolves to the application 404 (thrown here, so it is handled above this group).
 */
export default function DemoLayout({ children }: { children: ReactNode }) {
  const scenarios = demoScenarioCatalog();
  if (!scenarios) notFound();
  return (
    <div className="min-h-screen bg-ink text-paper">
      <SkipLink />
      <DemoBanner />
      <DemoSampleProjectHost
        scenarios={scenarios.map(({ projectId, scenarioId }) => ({ projectId, scenarioId }))}
      >
        {children}
      </DemoSampleProjectHost>
    </div>
  );
}
