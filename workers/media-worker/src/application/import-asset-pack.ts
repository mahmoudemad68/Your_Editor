/** Imports the files of an asset pack into the registry (US-411). Every file is hostile media. */
import {
  Asset,
  type AssetCategory,
  AssetConflict,
  type AssetId,
  type AssetRepository,
  type AssetSnapshot,
  type AssetTechnical,
  DomainError,
  type Instant,
  maxAssetBytes,
  type MediaRejectionCode,
} from "@editagent/domain";
import { type AssetPackEntry } from "./asset-pack.js";
import { MediaRejected } from "./validate-media.js";

export type AssetRejectionCode =
  MediaRejectionCode | "file_missing" | "unsafe_path" | "unsafe_icon" | "unsupported_category";

export class AssetRejected extends Error {
  constructor(readonly code: AssetRejectionCode) {
    super(`Asset import rejected: ${code}.`);
    this.name = "AssetRejected";
  }
}

export interface StagedAssetFile {
  readonly filePath: string;
  readonly contentSha256: string;
  readonly byteSize: number;
  release(): Promise<void>;
}

/** Copies one pack file to a private place, so later steps cannot see different bytes. */
export interface AssetPackFiles {
  stage(file: string, maxBytes: number, signal: AbortSignal): Promise<StagedAssetFile>;
}

export interface AssetFileValidator {
  validate(
    category: AssetCategory,
    filePath: string,
    signal: AbortSignal,
  ): Promise<{ readonly technical: AssetTechnical; readonly validator: string }>;
}

export interface AssetObjects {
  put(asset: Asset, filePath: string, signal: AbortSignal): Promise<void>;
}

export interface AssetImportDependencies {
  readonly files: AssetPackFiles;
  readonly validator: AssetFileValidator;
  readonly objects: AssetObjects;
  readonly assets: AssetRepository;
  readonly now: () => Instant;
  readonly newId: (at: Instant) => AssetId;
}

/** A pack describes known bytes in another way that does not change the right to use them. */
export interface AssetDifference {
  readonly field: "trust" | "category";
  readonly kept: string;
  readonly claimed: string;
}

export type AssetImportResult =
  | { readonly status: "imported"; readonly file: string; readonly asset: Asset }
  | {
      readonly status: "duplicate";
      readonly file: string;
      /** The asset that was there first. It keeps its license, source, trust level and category. */
      readonly asset: Asset;
      /** False when this pack names another license or source. A person must look. */
      readonly sameRights: boolean;
      readonly differences: readonly AssetDifference[];
    }
  | { readonly status: "rejected"; readonly file: string; readonly code: AssetRejectionCode };

/**
 * One result per entry, in order. A rejected file does not stop the others. A storage or database
 * failure does, and the same import can then be repeated.
 */
export async function importAssetPack(
  entries: readonly AssetPackEntry[],
  signal: AbortSignal,
  deps: AssetImportDependencies,
): Promise<readonly AssetImportResult[]> {
  const results: AssetImportResult[] = [];
  for (const entry of entries) {
    signal.throwIfAborted();
    try {
      results.push(await importAsset(entry, signal, deps));
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof AssetRejected) && !(error instanceof MediaRejected)) throw error;
      results.push({ status: "rejected", file: entry.file, code: error.code });
    }
  }
  return results;
}

async function importAsset(
  entry: AssetPackEntry,
  signal: AbortSignal,
  deps: AssetImportDependencies,
): Promise<AssetImportResult> {
  const { category } = entry.details;
  const maxBytes = maxAssetBytes(category);
  if (maxBytes === 0) throw new AssetRejected("unsupported_category");
  const staged = await deps.files.stage(entry.file, maxBytes, signal);
  try {
    const known = await deps.assets.findByContent(staged.contentSha256);
    if (known !== null) return duplicate(entry, known);
    const checked = await deps.validator.validate(category, staged.filePath, signal);
    const at = deps.now();
    const asset = measured({
      ...entry.details,
      id: deps.newId(at),
      contentSha256: staged.contentSha256,
      byteSize: staged.byteSize,
      technical: checked.technical,
      validator: checked.validator,
      createdAt: at,
    });
    // The object is first, so a row never names a missing file. The key names the content, so a
    // concurrent import writes the same bytes and a leftover object is reused by the next import.
    await deps.objects.put(asset, staged.filePath, signal);
    try {
      await deps.assets.save(asset);
    } catch (error) {
      const winner =
        error instanceof AssetConflict
          ? await deps.assets.findByContent(asset.contentSha256)
          : null;
      if (winner === null) throw error;
      return duplicate(entry, winner);
    }
    return { status: "imported", file: entry.file, asset };
  } finally {
    await staged.release();
  }
}

/** The details were checked with the manifest, so only the measurements can be wrong here. */
function measured(snapshot: AssetSnapshot): Asset {
  try {
    return Asset.restore(snapshot);
  } catch (error) {
    if (error instanceof DomainError) throw new AssetRejected("invalid_metadata");
    throw error;
  }
}

function duplicate(entry: AssetPackEntry, asset: Asset): AssetImportResult {
  const { license, source, trustLevel, category } = entry.details;
  const known = asset.details;
  const compared: AssetDifference[] = [
    { field: "trust", kept: known.trustLevel, claimed: trustLevel },
    { field: "category", kept: known.category, claimed: category },
  ];
  return {
    status: "duplicate",
    file: entry.file,
    asset,
    sameRights:
      known.license.kind === license.kind &&
      known.license.id === license.id &&
      known.license.url === license.url &&
      known.license.attribution === license.attribution &&
      known.source.name === source.name &&
      known.source.url === source.url,
    differences: compared.filter(({ kept, claimed }) => kept !== claimed),
  };
}
