import { RecoveryScreen } from "../../../../presentation/auth-screen";

export const metadata = { title: "Account recovery — EditAgent" };

/** Recovery is not supported by the API; the page states it (Figma A/11). */
export default function RecoveryPage() {
  return <RecoveryScreen />;
}
