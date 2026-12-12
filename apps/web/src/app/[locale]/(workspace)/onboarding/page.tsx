import { isDemoModeEnabled } from "../../../../composition/workspace-mode";
import { OnboardingRoute } from "./onboarding-route";

export const dynamic = "force-dynamic";

/** Skippable first-run setup (Figma A/12–A/15). */
export default function OnboardingPage() {
  return <OnboardingRoute demoEnabled={isDemoModeEnabled()} />;
}
