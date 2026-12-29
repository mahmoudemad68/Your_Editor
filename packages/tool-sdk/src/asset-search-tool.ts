/** US-412: `assets.search-assets` finds assets of the library by meaning. It changes nothing. */
import { SPDX_LICENSE_IDS } from "@editagent/domain";
import {
  ASSET_ORIENTATIONS,
  ASSET_SEARCH_CATEGORIES,
  MAX_ASSET_SEARCH_RESULTS,
  MAX_ASSET_SEARCH_TEXT,
  assetSearchText,
  type AssetOrientation,
  type AssetSearch,
  type AssetSearchCategory,
  type AssetSearchHit,
  type AssetSearchLicense,
} from "./asset-search.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, type JsonSchema } from "./validation.js";

export const ASSET_SEARCH_TOOL = Object.freeze({
  name: "assets.search-assets",
  version: "1.0.0",
});
const LICENSES: readonly string[] = [...SPDX_LICENSE_IDS, "named"];
const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: "object", additionalProperties: false, properties, required }) as JsonSchema;
const oneOf = (values: readonly string[]) => ({
  type: "string",
  enum: [...values],
  maxLength: Math.max(...values.map((v) => v.length)),
});
const hex = (n: number) => "[a-f0-9]".repeat(n);
const assetId = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const timeUs = (description: string) => ({
  type: "string",
  description,
  minLength: 1,
  maxLength: 16,
  pattern: "^0$(?![\\s\\S])|^[1-9]$(?![\\s\\S])|^[1-9][0-9]+$(?![\\s\\S])",
});
const size = { type: "integer", minimum: 1, maximum: 1_000_000 };

export function assetSearchToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000600",
    ...ASSET_SEARCH_TOOL,
    description:
      "Find assets of the shared library by what they mean, in Arabic or English, best match first. Every filter is strict, so fewer assets than the limit, or none, can come back.",
    inputSchema: closed(
      {
        query: {
          type: "string",
          description: "What the asset should show, sound like or fit, in a few words.",
          minLength: 1,
          maxLength: MAX_ASSET_SEARCH_TEXT,
        },
        category: oneOf(ASSET_SEARCH_CATEGORIES),
        orientation: {
          ...oneOf(ASSET_ORIENTATIONS),
          description: "Only assets of this shape. Use portrait for a 9:16 video.",
        },
        minDurationUs: timeUs("The shortest duration in microseconds."),
        maxDurationUs: timeUs("The longest duration in microseconds."),
        licenses: {
          type: "array",
          description:
            "Only assets with one of these licenses. CC0-1.0 needs no credit. named is a license without an SPDX id.",
          minItems: 1,
          maxItems: LICENSES.length,
          uniqueItems: true,
          items: oneOf(LICENSES),
        },
        limit: { type: "integer", minimum: 1, maximum: MAX_ASSET_SEARCH_RESULTS },
      },
      ["query", "category", "limit"],
    ),
    // No name, tag, description or credit: those are texts of an asset pack, and a caller would
    // read them as if this system had written them.
    outputSchema: closed({
      schemaVersion: { type: "integer", const: 1 },
      kind: { type: "string", const: "asset-search", maxLength: 12 },
      assets: {
        type: "array",
        maxItems: MAX_ASSET_SEARCH_RESULTS,
        items: closed(
          {
            assetId,
            category: oneOf(ASSET_SEARCH_CATEGORIES),
            score: { type: "number", minimum: -2, maximum: 2 },
            durationUs: timeUs("The duration in microseconds."),
            width: size,
            height: size,
            orientation: oneOf(ASSET_ORIENTATIONS),
            bpm: { type: "integer", minimum: 20, maximum: 300 },
            license: oneOf(LICENSES),
            attributionRequired: { type: "boolean" },
            trustLevel: oneOf(["first_party", "curated", "untrusted"]),
          },
          ["assetId", "category", "score", "license", "attributionRequired", "trustLevel"],
        ),
      },
      notIndexed: { type: "integer", minimum: 0, maximum: 2_147_483_647 },
    }),
    permissions: ["project.read", "asset.read"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    // The first search of an AI worker also loads its models, which takes seconds.
    timeoutMs: 20_000,
    mutating: false,
    validationRules: [],
  };
}
interface SearchInput {
  readonly query: string;
  readonly category: AssetSearchCategory;
  readonly orientation?: AssetOrientation;
  readonly minDurationUs?: string;
  readonly maxDurationUs?: string;
  readonly licenses?: readonly AssetSearchLicense[];
  readonly limit: number;
}
export const orientationOf = (width: number, height: number): AssetOrientation =>
  width === height ? "square" : width > height ? "landscape" : "portrait";

function describe(hit: AssetSearchHit) {
  const { width, height } = hit;
  return {
    assetId: hit.assetId,
    category: hit.category,
    score: Math.round(hit.score * 10_000) / 10_000,
    ...(hit.durationUs === null ? {} : { durationUs: hit.durationUs.toString() }),
    ...(width === null || height === null
      ? {}
      : { width, height, orientation: orientationOf(width, height) }),
    ...(hit.bpm === null ? {} : { bpm: hit.bpm }),
    license: hit.license,
    attributionRequired: hit.attributionRequired,
    trustLevel: hit.trustLevel,
  };
}
class SearchAssetsTool implements ITool {
  constructor(private readonly library: AssetSearch) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      stop = () => controller.abort();
    if (context.signal.aborted) stop();
    context.signal.addEventListener("abort", stop, { once: true });
    const result = this.search(input as SearchInput, context, controller.signal).finally(() =>
      context.signal.removeEventListener("abort", stop),
    );
    // The search deletes its query before it ends.
    const cancel = async () => {
      stop();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async search(
    { query, minDurationUs, maxDurationUs, ...filters }: SearchInput,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    if (context.resource.kind !== "project") throw new ToolError("invalid_subject");
    const text = assetSearchText(query),
      shortest = minDurationUs === undefined ? undefined : BigInt(minDurationUs),
      longest = maxDurationUs === undefined ? undefined : BigInt(maxDurationUs);
    // Normalization can make a text longer than the schema allows.
    if (!text || [...text].length > MAX_ASSET_SEARCH_TEXT) throw new ToolError("invalid_input");
    if (shortest !== undefined && longest !== undefined && shortest > longest)
      throw new ToolError("invalid_input");
    const { hits, notIndexed } = await this.library.search(
      {
        projectId: context.projectId,
        text,
        ...filters,
        ...(shortest === undefined ? {} : { minDurationUs: shortest }),
        ...(longest === undefined ? {} : { maxDurationUs: longest }),
      },
      signal,
    );
    return {
      costMicros: 0,
      output: { schemaVersion: 1, kind: "asset-search", assets: hits.map(describe), notIndexed },
    };
  }
}
export function registerAssetSearchTool(
  registry: ToolRegistry,
  library: AssetSearch,
): ToolRegistry {
  registry.register(assetSearchToolManifest(), {
    mode: "in-process",
    tool: new SearchAssetsTool(library),
  });
  return registry;
}
