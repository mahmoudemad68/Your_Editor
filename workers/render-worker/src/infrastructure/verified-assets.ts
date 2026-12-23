import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { RendererWorkInput, StagedFile, VerifiedAsset } from "../application/ports.js";
import { fileSha } from "./storage.js";
/** Every staged byte of one job, originals and proxies together. */
export const MAX_STAGED_BYTES = 536870912;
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
  let total = 0;
  const verifyFile = async (staged: StagedFile, extensions: string) => {
    total += staged.byteSize;
    if (
      typeof staged.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(staged.sha256) ||
      typeof staged.name !== "string" ||
      !new RegExp(`^[a-f0-9]{64}\\.(${extensions})$`).test(staged.name) ||
      !staged.name.startsWith(staged.sha256 + ".") ||
      !Number.isSafeInteger(staged.byteSize) ||
      staged.byteSize < 1 ||
      total > MAX_STAGED_BYTES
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
  };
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
    await verifyFile(a, "mp4|wav|png|jpg");
    if (a.proxy) await verifyFile(a.proxy, "mp4");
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
