import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { createServiceLogger } from "@editagent/shared";
import { PermanentJobError } from "@editagent/job-queue";
import type { RenderInput, ResolvedAsset, StagedFile } from "../application/ports.js";
import { canonicalJson } from "./contract.js";
import type { RenderObjects } from "./storage.js";
import { MAX_STAGED_BYTES, stagedBytes } from "./verified-assets.js";

/**
 * Makes one workspace budget hold the assets and every other staged input. Proxies only save time,
 * so they give way first. Inputs that still do not fit are refused before anything is downloaded.
 */
export function fitWorkspace(
  resolved: readonly ResolvedAsset[],
  others: readonly StagedFile[],
): ResolvedAsset[] {
  const originals = resolved.map(({ proxy: _proxy, ...original }): ResolvedAsset => original);
  let room = MAX_STAGED_BYTES - stagedBytes([...originals, ...others]);
  // A size that is not a number leaves no room either.
  if (!(room >= 0)) throw new PermanentJobError("Render inputs exceed the workspace limit.");
  return originals.map((original, index) => {
    const proxy = resolved[index]!.proxy;
    if (!proxy || proxy.byteSize > room) return original;
    room -= proxy.byteSize;
    return { ...original, proxy };
  });
}

/**
 * Identity of a render's inputs. It names project fonts by their IDs, inside the timeline: the
 * content behind an ID never changes. A proxy only stands in for the picture of an original that is
 * already part of it, so a proxy that appears between two attempts does not change the identity.
 */
export function renderSignature(input: RenderInput, resolved: readonly ResolvedAsset[]): string {
  const assets = resolved.map(({ proxy: _proxy, ...original }) => original);
  return createHash("sha256").update(canonicalJson({ input, assets })).digest("hex");
}

/**
 * Stages every original, then the proxies. A preview without its proxy is slower, not wrong, so a
 * proxy that cannot be fetched is dropped and its original picture is used.
 */
export async function stageAssets(
  objects: Pick<RenderObjects, "stage">,
  resolved: readonly ResolvedAsset[],
  work: string,
  signal: AbortSignal,
  context: { readonly jobId: string; readonly correlationId: string },
): Promise<ResolvedAsset[]> {
  const staged = new Set<string>();
  const stage = async (file: NonNullable<ResolvedAsset["proxy"]>) => {
    if (staged.has(file.name)) return;
    await objects.stage(file.objectKey, path.join(work, file.name), file, signal);
    staged.add(file.name);
  };
  for (const asset of resolved) await stage(asset);
  const usable: ResolvedAsset[] = [];
  for (const { proxy, ...original } of resolved) {
    try {
      if (proxy) await stage(proxy);
      usable.push(proxy ? { ...original, proxy } : original);
    } catch {
      signal.throwIfAborted();
      await rm(path.join(work, proxy!.name), { force: true });
      createServiceLogger("render-worker").warn(
        { ...context, errorCode: "render_proxy_unavailable" },
        "render.proxy.skipped",
      );
      usable.push(original);
    }
  }
  return usable;
}
