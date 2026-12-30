/**
 * Asset registry (US-411). An Asset exists only for bytes that passed hostile-file validation and
 * that name their license and source. Fonts have their own registry in font.ts.
 */
import { type Instant } from "../../kernel/clock.js";
import { DomainError } from "../../kernel/error.js";
import { type AssetId, assetId } from "../../kernel/id.js";
import {
  type AssetLicense,
  assetLicense,
  optionalHttpsUrl,
  printable,
  registeredLicense,
  requiresAttribution,
} from "./asset-license.js";

const MIB = 1024 * 1024;

/**
 * What each category stores. A category without a format has no validator yet, so nothing can be
 * imported into it.
 */
const CATEGORIES = {
  music: { mimeTypes: ["audio/mp4"], maxBytes: 50 * MIB },
  sound_effect: { mimeTypes: ["audio/mp4"], maxBytes: 10 * MIB },
  broll: { mimeTypes: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 200 * MIB },
  icon: { mimeTypes: ["image/svg+xml"], maxBytes: 64 * 1024 },
  image: { mimeTypes: [], maxBytes: 0 },
  lut: { mimeTypes: [], maxBytes: 0 },
  template: { mimeTypes: [], maxBytes: 0 },
} as const satisfies Record<string, { mimeTypes: readonly string[]; maxBytes: number }>;

export type AssetCategory = keyof typeof CATEGORIES;
export const ASSET_CATEGORIES = Object.freeze(Object.keys(CATEGORIES)) as readonly AssetCategory[];

const EXTENSIONS = {
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "image/svg+xml": "svg",
} as const;
export type AssetMimeType = keyof typeof EXTENSIONS;

/** first_party: this project made it. curated: a person reviewed the pack. untrusted: neither. */
export const ASSET_TRUST_LEVELS = ["first_party", "curated", "untrusted"] as const;
export type AssetTrustLevel = (typeof ASSET_TRUST_LEVELS)[number];

/** The one source name that claims the project itself made the asset. */
export const PROJECT_GENERATED_SOURCE = "project-generated";

export interface AssetSource {
  readonly name: string;
  readonly url: string | null;
}

/** The part of a track that can repeat, in integer microseconds of the file. A person chose it by ear
 * and the import measured both sides of the jump. */
export interface MusicLoop {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export const MUSIC_LOOP_LIMITS = Object.freeze({
  minUs: 2_000_000n,
  /** The music goes on behind the end of the loop: a repetition starts up to a frame later. */
  tailUs: 250_000n,
});

export interface MusicTraits {
  readonly bpm: number;
  readonly moods: readonly string[];
  /** A track without it plays once and is never repeated. */
  readonly loop?: MusicLoop;
}

/** What a pack declares about an asset. The trust level comes from whoever runs the import. */
export interface AssetDetails {
  readonly category: AssetCategory;
  readonly name: string;
  readonly description: string | null;
  readonly tags: readonly string[];
  readonly music: MusicTraits | null;
  readonly license: AssetLicense;
  readonly source: AssetSource;
  readonly trustLevel: AssetTrustLevel;
}

/** What validation measured. Nothing here is taken from a declaration. */
export interface AssetTechnical {
  readonly mimeType: string;
  /** Integer microseconds. Null for an icon. */
  readonly durationUs: bigint | null;
  /** Display size, after rotation. */
  readonly width: number | null;
  readonly height: number | null;
  readonly videoCodec: string | null;
  readonly audioCodec: string | null;
  readonly sampleRate: number | null;
  readonly audioChannels: number | null;
}

export interface AssetSnapshot extends AssetDetails {
  readonly id: string;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly technical: AssetTechnical;
  readonly validator: string;
  readonly createdAt: Instant;
}

/** The registry already has these bytes. */
export class AssetConflict extends DomainError {
  constructor() {
    super("This asset is already registered.");
    this.name = "AssetConflict";
  }
}

export function assetCategory(value: string): AssetCategory {
  if (!(ASSET_CATEGORIES as readonly string[]).includes(value))
    throw new DomainError(`An asset category must be one of ${ASSET_CATEGORIES.join(", ")}.`);
  return value as AssetCategory;
}

/** Zero for a category that cannot be imported yet. */
export function maxAssetBytes(category: AssetCategory): number {
  return CATEGORIES[category].maxBytes;
}

export function assetTags(values: readonly string[]): readonly string[] {
  return slugs(values, 20, "Asset tags");
}

interface DetailsClaim {
  readonly category: string;
  readonly name: string;
  readonly description: string | null;
  readonly tags: readonly string[];
  readonly music: MusicTraits | null;
  readonly license: Parameters<typeof assetLicense>[0] | null | undefined;
  readonly source: AssetSource | null | undefined;
  readonly trustLevel: string;
}

/** Checks everything a pack declares, before any of its bytes are read. */
export function assetDetails(value: DetailsClaim): AssetDetails {
  return checkedDetails(value, assetLicense);
}

function checkedDetails(value: DetailsClaim, license: typeof assetLicense): AssetDetails {
  const category = assetCategory(value.category);
  if (value.license == null) throw new DomainError("An asset requires a license.");
  if (value.source == null) throw new DomainError("An asset requires a source.");
  if (!(ASSET_TRUST_LEVELS as readonly string[]).includes(value.trustLevel))
    throw new DomainError(`An asset trust level must be one of ${ASSET_TRUST_LEVELS.join(", ")}.`);
  const source = Object.freeze({
    name: printable(value.source.name, 200, "An asset source"),
    url: optionalHttpsUrl(value.source.url, "source"),
  });
  if ((source.name === PROJECT_GENERATED_SOURCE) !== (value.trustLevel === "first_party"))
    throw new DomainError(
      `Only first-party assets have the source ${PROJECT_GENERATED_SOURCE}, and all of them do.`,
    );
  if ((value.music !== null) !== (category === "music"))
    throw new DomainError("Music, and only music, has a tempo and moods.");
  return Object.freeze({
    category,
    name: printable(value.name, 120, "An asset name"),
    description:
      value.description === null ? null : printable(value.description, 500, "An asset description"),
    tags: assetTags(value.tags),
    music: value.music === null ? null : musicTraits(value.music),
    license: license(value.license),
    source,
    trustLevel: value.trustLevel as AssetTrustLevel,
  });
}

/** Server-owned key. It names the content, so the same bytes always have one object. */
export function assetStorageKey(contentSha256: string, mimeType: string): string {
  return `assets/sha256/${sha256(contentSha256)}.${EXTENSIONS[storedMimeType(mimeType)]}`;
}

export class Asset {
  readonly id: AssetId;
  readonly details: AssetDetails;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly technical: AssetTechnical;
  readonly validator: string;
  readonly createdAt: Instant;

  private constructor(value: AssetSnapshot) {
    this.id = assetId(value.id);
    this.details = checkedDetails(value, registeredLicense);
    const category = this.details.category;
    this.contentSha256 = sha256(value.contentSha256);
    if (
      !Number.isSafeInteger(value.byteSize) ||
      value.byteSize < 1 ||
      value.byteSize > maxAssetBytes(category)
    )
      throw new DomainError(`The byte size is not allowed for the category ${category}.`);
    this.byteSize = value.byteSize;
    this.technical = assetTechnical(category, value.technical);
    const loop = this.details.music?.loop;
    if (loop && loop.endUs + MUSIC_LOOP_LIMITS.tailUs > (this.technical.durationUs ?? 0n))
      throw new DomainError("The music must go on for a moment behind the end of its loop.");
    if (!/^[a-z0-9-]{1,80}$/.test(value.validator))
      throw new DomainError("An asset requires the validator that accepted it.");
    this.validator = value.validator;
    this.createdAt = value.createdAt;
    Object.freeze(this);
  }

  /** Does not repeat the license rules of assetDetails, which can change after an import. */
  static restore(snapshot: AssetSnapshot): Asset {
    return new Asset(snapshot);
  }

  get storageKey(): string {
    return assetStorageKey(this.contentSha256, this.technical.mimeType);
  }

  toSnapshot(): AssetSnapshot {
    return {
      ...this.details,
      id: this.id,
      contentSha256: this.contentSha256,
      byteSize: this.byteSize,
      technical: this.technical,
      validator: this.validator,
      createdAt: this.createdAt,
    };
  }
}

/** Every filter that is present must hold. */
export interface AssetQuery {
  readonly category?: AssetCategory;
  /** The asset has all of them. */
  readonly tags?: readonly string[];
  /** The asset has one of these SPDX licenses. A named license never matches, nor does an empty list. */
  readonly licenseIds?: readonly string[];
  /** Only assets whose license asks for no credit. */
  readonly attributionFree?: boolean;
  readonly trustLevels?: readonly AssetTrustLevel[];
  /** 1 to 200. The default is 50. */
  readonly limit?: number;
}

export const DEFAULT_ASSET_LIMIT = 50;

export function assetQueryLimit(query: AssetQuery): number {
  const limit = query.limit ?? DEFAULT_ASSET_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new DomainError("An asset search returns 1 to 200 assets.");
  return limit;
}

/** The meaning of AssetQuery. A provider that cannot filter at its source applies this. */
export function matchesAssetQuery(details: AssetDetails, query: AssetQuery): boolean {
  return (
    (query.category === undefined || details.category === query.category) &&
    (query.tags ?? []).every((tag) => details.tags.includes(tag)) &&
    (query.licenseIds === undefined ||
      (details.license.kind === "spdx" && query.licenseIds.includes(details.license.id))) &&
    (query.attributionFree !== true || !requiresAttribution(details.license)) &&
    (query.trustLevels === undefined || query.trustLevels.includes(details.trustLevel))
  );
}

export interface AssetRepository {
  find(id: AssetId): Promise<Asset | null>;
  findByContent(contentSha256: string): Promise<Asset | null>;
  /** Oldest first, at most the limit of the query. */
  search(query: AssetQuery): Promise<readonly Asset[]>;
  /** Throws AssetConflict when the registry already has these bytes. */
  save(asset: Asset): Promise<void>;
}

function musicTraits(value: MusicTraits): MusicTraits {
  if (!Number.isInteger(value.bpm) || value.bpm < 20 || value.bpm > 300)
    throw new DomainError("The tempo of music must be 20 to 300 whole beats per minute.");
  const moods = slugs(value.moods, 5, "Music moods");
  if (moods.length === 0) throw new DomainError("Music requires at least one mood.");
  return Object.freeze({
    bpm: value.bpm,
    moods,
    ...(value.loop ? { loop: musicLoop(value.loop) } : {}),
  });
}

function musicLoop({ startUs, endUs }: MusicLoop): MusicLoop {
  if (startUs < 0n || endUs - startUs < MUSIC_LOOP_LIMITS.minUs)
    throw new DomainError("The loop of a track must be a range of at least two seconds.");
  return Object.freeze({ startUs, endUs });
}

function assetTechnical(category: AssetCategory, value: AssetTechnical): AssetTechnical {
  if (!(CATEGORIES[category].mimeTypes as readonly string[]).includes(value.mimeType))
    throw new DomainError(`The file type is not allowed for the category ${category}.`);
  const size = [value.width, value.height];
  const timed = value.durationUs !== null && value.durationUs > 0n;
  const sound = [value.sampleRate, value.audioChannels].every(positive) && !!value.audioCodec;
  const silent = [value.sampleRate, value.audioChannels, value.audioCodec].every((v) => v === null);
  const picture = size.every(positive);
  const noPicture = [...size, value.videoCodec].every((v) => v === null);
  const valid =
    category === "broll"
      ? timed && picture && !!value.videoCodec && (sound || silent)
      : category === "icon"
        ? value.durationUs === null && picture && value.videoCodec === null && silent
        : timed && sound && noPicture;
  if (!valid) throw new DomainError(`The measured media does not fit the category ${category}.`);
  return Object.freeze({ ...value });
}

function positive(value: number | null): boolean {
  return value !== null && Number.isInteger(value) && value > 0;
}

function storedMimeType(value: string): AssetMimeType {
  if (!Object.hasOwn(EXTENSIONS, value)) throw new DomainError("The asset type is not supported.");
  return value as AssetMimeType;
}

function slugs(values: readonly string[], limit: number, label: string): readonly string[] {
  if (
    values.length > limit ||
    new Set(values).size !== values.length ||
    values.some((value) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 40)
  )
    throw new DomainError(`${label} must be at most ${limit} different lowercase words.`);
  return Object.freeze([...values]);
}

function sha256(value: string): string {
  if (!/^[0-9a-f]{64}$/.test(value))
    throw new DomainError("SHA-256 must be 64 lowercase hexadecimal characters.");
  return value;
}
