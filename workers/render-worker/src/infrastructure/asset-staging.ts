import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { createServiceLogger } from "@editagent/shared";
import type { RenderInput, ResolvedAsset } from "../application/ports.js";
import { canonicalJson } from "./contract.js";
import type { RenderObjects } from "./storage.js";

/**
 * Identity of a render's inputs. A proxy only stands in for the picture of an original that is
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
