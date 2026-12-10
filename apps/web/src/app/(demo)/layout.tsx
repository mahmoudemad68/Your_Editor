import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { isDemoModeEnabled } from "../../composition/workspace-mode";
import { DemoBanner } from "../../presentation/workspace/demo-banner";

// The flag is read per request on the server, never baked in at build time.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "EditAgent demo",
  robots: { index: false, follow: false },
};

/**
 * Isolated demo route group. When EDITAGENT_DEMO_MODE is not exactly `enabled`, every demo
 * route resolves to the application 404 (thrown here, so it is handled above this group).
 */
export default function DemoLayout({ children }: { children: ReactNode }) {
  if (!isDemoModeEnabled()) notFound();
  return (
    <div className="min-h-screen bg-ink text-paper">
      <DemoBanner />
      {children}
    </div>
  );
}
