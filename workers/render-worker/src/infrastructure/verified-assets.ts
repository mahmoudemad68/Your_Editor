import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { MAX_FONT_BYTES } from "@editagent/domain";
import type {
  RendererWorkInput,
  StagedFile,
  VerifiedAsset,
  VerifiedFont,
} from "../application/ports.js";
import { projectFontIds } from "../application/render-text.js";
import { fileSha } from "./storage.js";
/**
 * Every staged byte of one job: originals, proxies, fonts and any later kind of input. The rest of
 * the 2 GiB work volume is for the files that a render writes itself, such as the soundtrack.
 */
export const MAX_STAGED_BYTES = 536870912;
/** Counts each entry, also when two of them share one file. */
export function stagedBytes(files: Iterable<StagedFile & { readonly proxy?: StagedFile }>): number {
  let total = 0;
  for (const { byteSize, proxy } of files) total += byteSize + (proxy?.byteSize ?? 0);
  return total;
}
async function verifyFile(
  staged: StagedFile,
  extensions: string,
  work: string,
  signal: AbortSignal,
): Promise<void> {
  if (
    typeof staged.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(staged.sha256) ||
    typeof staged.name !== "string" ||
    !new RegExp(`^[a-f0-9]{64}\\.(${extensions})$`).test(staged.name) ||
    !staged.name.startsWith(staged.sha256 + ".") ||
    !Number.isSafeInteger(staged.byteSize) ||
    staged.byteSize < 1 ||
    staged.byteSize > MAX_STAGED_BYTES
  )
    throw new Error("Invalid staged identity.");
  const file = path.join(work, staged.name),
    st = await lstat(file);
  if (
    !st.isFile() ||
    st.size !== staged.byteSize ||
    (await realpath(file)) !== file ||
    (await fileSha(file, signal)) !== staged.sha256
  )
    throw new Error("Staged asset checksum mismatch.");
}
/** Everything staged for one job, checked again by each process that uses it. */
export async function verifyStaged(
  input: RendererWorkInput,
  rawAssets: unknown,
  rawFonts: unknown,
  work: string,
  signal: AbortSignal,
): Promise<{ assets: VerifiedAsset[]; fonts: VerifiedFont[] }> {
  const assets = await verifyStagedAssets(input, rawAssets, work, signal);
  const ids = "kind" in input ? [] : projectFontIds(input);
  if (!Array.isArray(rawFonts) || rawFonts.length !== ids.length)
    throw new Error("Invalid staged font set.");
  const fonts: VerifiedFont[] = [];
  for (const [index, value] of (rawFonts as unknown[]).entries()) {
    const font = value as VerifiedFont;
    if (
      !font ||
      typeof font !== "object" ||
      Object.keys(font).sort().join(",") !== "byteSize,fontId,name,sha256" ||
      font.fontId !== ids[index] ||
      font.byteSize > MAX_FONT_BYTES
    )
      throw new Error("Invalid staged identity.");
    fonts.push(font);
    if (stagedBytes([...assets, ...fonts]) > MAX_STAGED_BYTES)
      throw new Error("Staged inputs exceed the workspace limit.");
    await verifyFile(font, "ttf|otf", work, signal);
  }
  return { assets, fonts };
}
/** Independent executor validation; only exact content-bound filenames become HTTP routes. */
export async function verifyStagedAssets(
  input: RendererWorkInput,
  raw: unknown,
  work: string,
  signal: AbortSignal,
): Promise<VerifiedAsset[]> {
  const sources =
    "kind" in input
      ? input.sources
      : input.compositionId === "TimelineV1"
        ? input.props.timeline.sources
        : [];
  if (!Array.isArray(raw) || raw.length !== sources.length)
    throw new Error("Invalid staged asset set.");
  const previews =
    !("kind" in input) && input.compositionId === "TimelineV1" && input.profile === "preview";
  const ids = new Set<string>();
  const assets: VerifiedAsset[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") throw new Error("Invalid staged identity.");
    const a = value as VerifiedAsset;
    const keys = Object.keys(a).sort().join(",");
    const s = sources.find((s) => s.id === a.sourceId);
    if (
      keys !==
        (a.proxy === undefined
          ? "byteSize,durationUs,kind,name,sha256,sourceId"
          : "byteSize,durationUs,kind,name,proxy,sha256,sourceId") ||
      !s ||
      ids.has(a.sourceId) ||
      a.kind !== s.kind ||
      a.durationUs !== s.durationUs
    )
      throw new Error("Invalid staged identity.");
    if (
      a.proxy !== undefined &&
      (!previews ||
        a.kind !== "video" ||
        !a.proxy ||
        typeof a.proxy !== "object" ||
        Object.keys(a.proxy).sort().join(",") !== "byteSize,name,sha256")
    )
      throw new Error("Invalid staged identity.");
    if (stagedBytes([...assets, a]) > MAX_STAGED_BYTES)
      throw new Error("Staged inputs exceed the workspace limit.");
    await verifyFile(a, "mp4|wav|png|jpg", work, signal);
    if (a.proxy) await verifyFile(a.proxy, "mp4", work, signal);
    ids.add(a.sourceId);
    if (
      !("kind" in input) &&
      input.compositionId === "TimelineV1" &&
      input.props.timeline.captionsV1?.some(
        (c) =>
          c.assetId === a.sourceId &&
          (c.sourceSha256 !== a.sha256 || c.sourceDurationUs !== a.durationUs),
      )
    )
      throw new Error("Caption source provenance mismatch.");
    assets.push(a);
  }
  return assets;
}
