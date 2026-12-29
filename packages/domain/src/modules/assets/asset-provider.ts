/**
 * One port for every place an asset can come from: this registry now, internet providers in
 * US-507. A caller sees license, source and trust level before it fetches anything.
 */
import { DomainError } from "../../kernel/error.js";
import { assetId } from "../../kernel/id.js";
import { type AssetDetails, type AssetQuery, type AssetRepository } from "./asset.js";

export interface AssetCandidate {
  readonly provider: string;
  /** The provider's own name for the asset. Callers pass it back and do not read it. */
  readonly reference: string;
  readonly details: AssetDetails;
}

export interface FetchedAsset {
  readonly storageKey: string;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly mimeType: string;
  /** True until the bytes pass hostile-file validation. Quarantined bytes are not for use. */
  readonly quarantined: boolean;
}

export interface IAssetProvider {
  readonly name: string;
  search(query: AssetQuery, signal?: AbortSignal): Promise<readonly AssetCandidate[]>;
  /** Throws AssetUnavailable when the provider no longer has the asset. */
  fetch(candidate: AssetCandidate, signal?: AbortSignal): Promise<FetchedAsset>;
}

export class AssetUnavailable extends DomainError {
  constructor() {
    super("The asset is not available.");
    this.name = "AssetUnavailable";
  }
}

/** The local registry. Its assets were validated when they were imported. */
export class LocalAssetProvider implements IAssetProvider {
  readonly name = "local";

  constructor(private readonly assets: AssetRepository) {}

  async search(query: AssetQuery): Promise<readonly AssetCandidate[]> {
    return (await this.assets.search(query)).map((asset) => ({
      provider: this.name,
      reference: asset.id,
      details: asset.details,
    }));
  }

  async fetch(candidate: AssetCandidate): Promise<FetchedAsset> {
    const asset =
      candidate.provider === this.name
        ? await this.assets.find(assetId(candidate.reference))
        : null;
    if (asset === null) throw new AssetUnavailable();
    return {
      storageKey: asset.storageKey,
      contentSha256: asset.contentSha256,
      byteSize: asset.byteSize,
      mimeType: asset.technical.mimeType,
      quarantined: false,
    };
  }
}
