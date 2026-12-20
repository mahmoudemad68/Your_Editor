"use client";

import { AccountScreen } from "../../../../presentation/settings-screens";
import { AppShell } from "../../../../presentation/shell";

/** Account and current session (Figma I/01–I/02). */
export default function AccountPage() {
  return (
    <AppShell currentPath="/account">
      <AccountScreen />
    </AppShell>
  );
}
