import { metadataCopyFor } from "../../../../presentation/route-metadata-copy";
import { isDemoModeEnabled } from "../../../../composition/workspace-mode";
import { WelcomeScreen } from "../../../../presentation/welcome";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return { title: metadataCopyFor(locale).welcome };
}

/**
 * Public product introduction (Figma A/01). The demo link appears only when the server-side demo
 * flag is enabled; the page itself never loads demo adapters or fixtures.
 */
export default function WelcomePage() {
  return <WelcomeScreen demoEnabled={isDemoModeEnabled()} />;
}
