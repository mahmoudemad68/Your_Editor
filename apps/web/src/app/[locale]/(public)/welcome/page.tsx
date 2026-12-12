import { isDemoModeEnabled } from "../../../../composition/workspace-mode";
import { WelcomeScreen } from "../../../../presentation/welcome";

export const dynamic = "force-dynamic";

export const metadata = { title: "Welcome to EditAgent" };

/**
 * Public product introduction (Figma A/01). The demo link appears only when the server-side demo
 * flag is enabled; the page itself never loads demo adapters or fixtures.
 */
export default function WelcomePage() {
  return <WelcomeScreen demoEnabled={isDemoModeEnabled()} />;
}
