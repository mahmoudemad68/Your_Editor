import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveDemoWorkspace } from "../../../../../../../../composition/workspace-mode";

export const dynamic = "force-dynamic";

const cue = "Prepared sample export";
const captions = {
  srt: `1\n00:00:01,000 --> 00:00:04,000\n${cue}\n`,
  vtt: `WEBVTT\n\n00:01.000 --> 00:04.000\n${cue}\n`,
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ demoId: string; file: string }> },
) {
  const { demoId, file } = await params;
  if (!resolveDemoWorkspace(demoId)) return new Response(null, { status: 404 });

  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  if (file === "vtt" || file === "srt") {
    headers.set(
      "content-type",
      file === "vtt" ? "text/vtt; charset=utf-8" : "application/x-subrip; charset=utf-8",
    );
    headers.set("content-disposition", `attachment; filename="sample-export.${file}"`);
    return new Response(captions[file], { headers });
  }
  const sample =
    file === "captioned"
      ? join(process.cwd(), "src/presentation/export/samples/captioned.mp4")
      : file === "clean"
        ? join(process.cwd(), "src/presentation/export/samples/clean.mp4")
        : null;
  if (!sample) return new Response(null, { status: 404 });
  headers.set("content-type", "video/mp4");
  headers.set("content-disposition", 'attachment; filename="sample-export.mp4"');
  return new Response(new Uint8Array(await readFile(sample)), { headers });
}
