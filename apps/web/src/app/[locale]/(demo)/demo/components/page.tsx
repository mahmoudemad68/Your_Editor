import { builtinComponents } from "@editagent/composition";
import { ComponentGallery } from "../../../../../presentation/motion-graphics/component-gallery";
import { metadataCopyFor } from "../../../../../presentation/route-metadata-copy";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return { title: metadataCopyFor(locale).components };
}

export default function ComponentsPage() {
  return (
    <ComponentGallery
      components={builtinComponents
        .list()
        .map(({ name, version, description, duration, preview }) => ({
          name,
          version,
          description,
          duration,
          preview,
        }))}
    />
  );
}
