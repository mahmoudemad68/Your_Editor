"use client";

import { SettingsScreen } from "../../../../presentation/settings-screens";
import { AppShell } from "../../../../presentation/shell";

/** Appearance, language and notifications on this device (Figma I/03). */
export default function SettingsPage() {
  return (
    <AppShell currentPath="/settings">
      <SettingsScreen />
    </AppShell>
  );
}
