"use client";

import { browserProjectApi } from "../../../../presentation/browser-project-api";
import { Onboarding } from "../../../../presentation/onboarding";
import { AppShell } from "../../../../presentation/shell";

export function OnboardingRoute({ demoEnabled }: { demoEnabled: boolean }) {
  return (
    <AppShell currentPath="/onboarding">
      <Onboarding api={browserProjectApi} demoEnabled={demoEnabled} />
    </AppShell>
  );
}
