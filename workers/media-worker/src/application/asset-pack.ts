/** The asset pack manifest (US-411). It is untrusted input and is checked in full before any file. */
import Ajv2020 from "ajv/dist/2020.js";
import {
  type AssetDetails,
  assetDetails,
  type AssetTrustLevel,
  DomainError,
  type MusicTraits,
} from "@editagent/domain";
import { assetPackV1Schema } from "@editagent/schemas";

export interface AssetPackEntry {
  /** A relative path that cannot leave the pack. The schema allows no dot segment. */
  readonly file: string;
  readonly details: AssetDetails;
}

/** Nothing of the pack was imported. */
export class AssetPackInvalid extends Error {
  constructor(reason: string) {
    super(`The asset pack is not valid: ${reason}`);
    this.name = "AssetPackInvalid";
  }
}

interface ManifestAsset {
  readonly file: string;
  readonly category: string;
  readonly name: string;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly music?: {
    readonly bpm: number;
    readonly moods: readonly string[];
    readonly loop?: { readonly startUs: number; readonly endUs: number };
  };
  readonly license: {
    readonly kind: string;
    readonly id: string;
    readonly url?: string;
    readonly attribution?: string;
  };
  readonly source: { readonly name: string; readonly url?: string };
}

const validate = new Ajv2020({ strict: true }).compile<{
  readonly assets: readonly ManifestAsset[];
}>(assetPackV1Schema);

const musicTraits = ({ loop, ...traits }: NonNullable<ManifestAsset["music"]>): MusicTraits => ({
  ...traits,
  ...(loop ? { loop: { startUs: BigInt(loop.startUs), endUs: BigInt(loop.endUs) } } : {}),
});

/** The trust level is the operator's judgement. A manifest cannot state one. */
export function parseAssetPack(document: unknown, trustLevel: AssetTrustLevel): AssetPackEntry[] {
  if (!validate(document)) {
    const error = validate.errors?.[0];
    throw new AssetPackInvalid(`${error?.instancePath || "/"} ${error?.message ?? "is not valid"}`);
  }
  return document.assets.map((asset, index) => {
    try {
      return {
        file: asset.file,
        details: assetDetails({
          category: asset.category,
          name: asset.name,
          description: asset.description ?? null,
          tags: asset.tags,
          music: asset.music ? musicTraits(asset.music) : null,
          license: {
            kind: asset.license.kind,
            id: asset.license.id,
            url: asset.license.url ?? null,
            attribution: asset.license.attribution ?? null,
          },
          source: { name: asset.source.name, url: asset.source.url ?? null },
          trustLevel,
        }),
      };
    } catch (error) {
      if (error instanceof DomainError)
        throw new AssetPackInvalid(`/assets/${index} ${error.message}`);
      throw error;
    }
  });
}
