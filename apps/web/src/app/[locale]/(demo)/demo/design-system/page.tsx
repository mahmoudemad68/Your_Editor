import { metadataCopyFor } from "../../../../../presentation/route-metadata-copy";
import { DesignSystemGallery } from "./gallery";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return { title: metadataCopyFor(locale).designSystem };
}

export default function DesignSystemPage() {
  return <DesignSystemGallery />;
}
