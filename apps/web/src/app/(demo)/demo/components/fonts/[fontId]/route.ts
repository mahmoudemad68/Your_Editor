import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDemoModeEnabled } from "../../../../../../composition/workspace-mode";
import previewFonts from "../../../../../../presentation/motion-graphics/preview-fonts.json";

export const dynamic = "force-dynamic";

/** The default fonts of the renderer, for the component gallery. 404 unless the demo is enabled. */
export async function GET(_request: Request, { params }: { params: Promise<{ fontId: string }> }) {
  const { fontId } = await params,
    // The request only selects an entry of the list; it never becomes a part of the path.
    font = isDemoModeEnabled() && previewFonts.find(({ id }) => id === fontId);
  if (!font) return new Response(null, { status: 404 });
  const bytes = await readFile(join(process.cwd(), "../../packages/font-core/assets", font.file));
  return new Response(new Uint8Array(bytes), {
    headers: {
      "cache-control": "private, max-age=3600",
      "content-type": "font/ttf",
      "x-content-type-options": "nosniff",
    },
  });
}
