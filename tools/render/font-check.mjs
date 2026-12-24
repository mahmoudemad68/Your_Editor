/** US-407: compares renders of one mixed English and Arabic caption. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** One decoded frame, as one luminance byte per pixel. */
function frame(file) {
  return execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-i", file, "-vf", "select=eq(n\\,15)", "-frames:v", "1"],
      ...["-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
}
/** Pixels that differ by more than an encoder can explain. */
export function differentPixels(a, b) {
  assert.ok(a.length > 0);
  assert.equal(a.length, b.length);
  let different = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 48) different++;
  return different;
}
/**
 * The project font has the bytes of Inter, which has no Arabic. Its render has to look like the one
 * with the default font Inter, so the file of the project was used. Both have to differ from the
 * render with the installed font, which would also be the result if the browser ignored a font.
 */
export function verifyFontFallback(projectFile, interFile, installedFile) {
  const [project, inter, installed] = [projectFile, interFile, installedFile].map(frame);
  const report = {
    projectToInter: differentPixels(project, inter),
    projectToInstalled: differentPixels(project, installed),
  };
  assert.ok(report.projectToInter <= 20, `Project font differs: ${JSON.stringify(report)}`);
  assert.ok(report.projectToInstalled >= 300, `Font not applied: ${JSON.stringify(report)}`);
  return report;
}
