import { metadataCopyFor } from "../../../../presentation/route-metadata-copy";
import { RecoveryScreen } from "../../../../presentation/auth-screen";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return { title: metadataCopyFor(locale).recovery };
}

/** Recovery is not supported by the API; the page states it (Figma A/11). */
export default function RecoveryPage() {
  return <RecoveryScreen />;
}
