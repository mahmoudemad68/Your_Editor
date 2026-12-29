/**
 * Font registry (US-406). A Font exists only for bytes that passed validation and were
 * re-serialized. The uploaded original is quarantined and is never part of this entity.
 */
import { type Instant } from "../../kernel/clock.js";
import { DomainError } from "../../kernel/error.js";
import { type FontId, fontId, type ProjectId, projectId } from "../../kernel/id.js";
import { type FontSelection } from "./font-selection.js";

/** 8 MiB. Exactly this size is accepted. */
export const MAX_FONT_UPLOAD_BYTES = 8 * 1024 * 1024;
/** 16 MiB. Bounds every stored font. */
export const MAX_FONT_BYTES = 16 * 1024 * 1024;

export const FONT_REJECTION_MESSAGES = {
  empty_font: "The font is empty.",
  file_size_limit_exceeded: "The font exceeds the allowed file size.",
  unsupported_format: "The file is not a TTF or OTF font.",
  compressed_font_unsupported:
    "WOFF and WOFF2 fonts are not supported. Convert the font to TTF or OTF, then upload that file.",
  format_mismatch: "The font does not match its declared format.",
  malformed_font: "The font is malformed or incomplete.",
  checksum_mismatch: "The font table checksums do not match.",
  table_limit_exceeded: "The font has too many tables.",
  missing_table: "The font does not have the required tables.",
  variable_font_unsupported:
    "Variable fonts are not supported. Upload a static font file for each weight.",
  resource_limit_exceeded: "The font exceeded validation resource limits.",
  unusable_metadata: "The font does not name a usable family, weight or character map.",
} as const;
export type FontRejectionCode = keyof typeof FONT_REJECTION_MESSAGES;

/** The verdict on hostile bytes. Nothing about the font is stored or served. */
export class FontRejected extends DomainError {
  constructor(readonly code: FontRejectionCode) {
    super(FONT_REJECTION_MESSAGES[code]);
    this.name = "FontRejected";
  }
}

/** The same source file was registered twice for one Project. */
export class FontConflict extends DomainError {
  constructor() {
    super("This font is already registered.");
    this.name = "FontConflict";
  }
}

const UPLOAD_MIME_TYPES = {
  "font/ttf": "ttf",
  "font/otf": "otf",
} as const;
/** Web fonts. Unpacking them costs time that no limit bounds, so they are refused unread. */
export const COMPRESSED_FONT_MIME_TYPES: readonly string[] = ["font/woff", "font/woff2"];
export type FontMimeType = keyof typeof UPLOAD_MIME_TYPES;
export type FontUploadFormat = (typeof UPLOAD_MIME_TYPES)[FontMimeType];
/** Fonts are never compressed, so nothing here or in a consumer decodes one. */
export type FontFormat = "ttf" | "otf";

export const FONT_TAGS = ["modern", "clean", "educational"] as const;
export type FontTag = (typeof FONT_TAGS)[number];
export const FONT_STYLES = ["normal", "italic", "oblique"] as const;
export type FontStyle = (typeof FONT_STYLES)[number];
/** ISO 15924 codes of the scripts the registry detects. */
export const FONT_SCRIPTS = ["Latn", "Arab", "Cyrl", "Grek", "Hebr"] as const;
export type FontScript = (typeof FONT_SCRIPTS)[number];

export interface FontMetadata {
  readonly family: string;
  /** Ascending. A variable font lists every hundred its weight axis reaches. */
  readonly weights: readonly number[];
  readonly styles: readonly FontStyle[];
  readonly scripts: readonly FontScript[];
  readonly variable: boolean;
  /** Text the font declares about itself. It is not a verified license grant. */
  readonly licenseDescription: string | null;
  readonly licenseUrl: string | null;
}

export interface FontSnapshot extends FontMetadata {
  readonly id: string;
  readonly projectId: string;
  readonly displayFilename: string;
  readonly sourceFormat: string;
  readonly sourceSha256: string;
  readonly format: string;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly tags: readonly string[];
  readonly validator: string;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
}

export function fontUploadFormat(mimeType: string): FontUploadFormat {
  if (COMPRESSED_FONT_MIME_TYPES.includes(mimeType))
    throw new FontRejected("compressed_font_unsupported");
  if (!Object.hasOwn(UPLOAD_MIME_TYPES, mimeType))
    throw new DomainError("Font MIME type must be font/ttf or font/otf.");
  return UPLOAD_MIME_TYPES[mimeType as FontMimeType];
}

export function fontTags(values: readonly string[]): readonly FontTag[] {
  if (new Set(values).size !== values.length) throw new DomainError("Font tags must be unique.");
  if (values.some((value) => !(FONT_TAGS as readonly string[]).includes(value)))
    throw new DomainError(`Font tags must be ${FONT_TAGS.join(", ")}.`);
  return Object.freeze(FONT_TAGS.filter((tag) => values.includes(tag)));
}

/** Where the hostile upload waits. No reader is ever given this key. */
export function fontQuarantineKey(project: ProjectId, sourceSha256: string): string {
  return `projects/${projectId(project)}/fonts/quarantine/${sha256(sourceSha256)}`;
}

/** Server-owned key of the re-serialized font. */
export function fontStorageKey(
  project: ProjectId,
  contentSha256: string,
  format: FontFormat,
): string {
  return `projects/${projectId(project)}/fonts/sha256/${sha256(contentSha256)}.${format}`;
}

export class Font {
  readonly id: FontId;
  readonly projectId: ProjectId;
  readonly displayFilename: string;
  readonly sourceFormat: FontUploadFormat;
  readonly sourceSha256: string;
  readonly format: FontFormat;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly metadata: FontMetadata;
  readonly tags: readonly FontTag[];
  readonly validator: string;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;

  private constructor(value: FontSnapshot) {
    this.id = fontId(value.id);
    this.projectId = projectId(value.projectId);
    if (value.displayFilename.length < 1 || value.displayFilename.length > 255)
      throw new DomainError("A font display filename must be 1 to 255 characters.");
    this.displayFilename = value.displayFilename;
    this.sourceFormat = oneOf(value.sourceFormat, ["ttf", "otf"], "source format");
    this.sourceSha256 = sha256(value.sourceSha256);
    this.format = oneOf(value.format, ["ttf", "otf"], "format");
    if (this.sourceFormat !== this.format)
      throw new DomainError("A stored font keeps its outline format.");
    this.contentSha256 = sha256(value.contentSha256);
    if (
      !Number.isSafeInteger(value.byteSize) ||
      value.byteSize < 1 ||
      value.byteSize > MAX_FONT_BYTES
    )
      throw new DomainError("Font byte size must be from 1 byte through 16 MiB.");
    this.byteSize = value.byteSize;
    this.metadata = fontMetadata(value);
    this.tags = fontTags(value.tags);
    if (!/^[a-z0-9-]{1,64}$/.test(value.validator))
      throw new DomainError("A font requires the validator that accepted it.");
    this.validator = value.validator;
    if (value.createdAt > value.updatedAt)
      throw new DomainError("A font cannot be updated before it is created.");
    this.createdAt = value.createdAt;
    this.updatedAt = value.updatedAt;
    Object.freeze(this);
  }

  static restore(snapshot: FontSnapshot): Font {
    return new Font(snapshot);
  }

  get storageKey(): string {
    return fontStorageKey(this.projectId, this.contentSha256, this.format);
  }

  withTags(tags: readonly string[], at: Instant): Font {
    return new Font({ ...this.toSnapshot(), tags, updatedAt: at });
  }

  toSnapshot(): FontSnapshot {
    return {
      ...this.metadata,
      id: this.id,
      projectId: this.projectId,
      displayFilename: this.displayFilename,
      sourceFormat: this.sourceFormat,
      sourceSha256: this.sourceSha256,
      format: this.format,
      contentSha256: this.contentSha256,
      byteSize: this.byteSize,
      tags: this.tags,
      validator: this.validator,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}

export interface FontRepository {
  /** Both ids are required, so a caller cannot read a font of another Project. */
  find(project: ProjectId, id: FontId): Promise<Font | null>;
  findBySource(project: ProjectId, sourceSha256: string): Promise<Font | null>;
  listByProject(project: ProjectId): Promise<readonly Font[]>;
  /** Throws FontConflict when the Project already registered this source. */
  save(font: Font): Promise<void>;
  saveTags(font: Font): Promise<void>;
  /** Null when the Project has no saved selection. */
  findSelection(project: ProjectId): Promise<FontSelection | null>;
  /** Replaces the whole selection. The caller has checked that the Project has every font. */
  saveSelection(project: ProjectId, selection: FontSelection, at: Instant): Promise<void>;
}

export function supportsArabic(metadata: Pick<FontMetadata, "scripts">): boolean {
  return metadata.scripts.includes("Arab");
}

export function fontMetadata(value: FontMetadata): FontMetadata {
  const { family, weights, styles, scripts, licenseDescription, licenseUrl } = value;
  const text = (item: string | null, limit: number) =>
    item === null || (item.length >= 1 && item.length <= limit && !hasControls(item));
  if (!text(family, 128) || family === null)
    throw new DomainError("A font family must be 1 to 128 printable characters.");
  if (
    weights.length < 1 ||
    weights.length > 10 ||
    weights.some((w, i) => !Number.isInteger(w) || w < 1 || w > 1000 || w <= (weights[i - 1] ?? 0))
  )
    throw new DomainError("Font weights must be ascending integers from 1 to 1000.");
  if (styles.length < 1 || !subset(styles, FONT_STYLES))
    throw new DomainError("Font styles are not valid.");
  if (!subset(scripts, FONT_SCRIPTS)) throw new DomainError("Font scripts are not valid.");
  if (!text(licenseDescription, 2000) || !text(licenseUrl, 500))
    throw new DomainError("Font license text is not valid.");
  if (licenseUrl !== null && !/^https?:\/\//.test(licenseUrl))
    throw new DomainError("A font license URL must be HTTP or HTTPS.");
  return Object.freeze({
    family,
    weights: Object.freeze([...weights]),
    styles: Object.freeze([...styles]),
    scripts: Object.freeze([...scripts]),
    variable: value.variable,
    licenseDescription,
    licenseUrl,
  });
}

function subset(values: readonly string[], allowed: readonly string[]): boolean {
  return new Set(values).size === values.length && values.every((v) => allowed.includes(v));
}

function hasControls(value: string): boolean {
  return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

function oneOf<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value))
    throw new DomainError(`The font ${label} is not supported.`);
  return value as T;
}

function sha256(value: string): string {
  if (!/^[0-9a-f]{64}$/.test(value))
    throw new DomainError("SHA-256 must be 64 lowercase hexadecimal characters.");
  return value;
}
