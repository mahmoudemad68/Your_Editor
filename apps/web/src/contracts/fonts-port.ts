import type { components } from "../generated/schema";

export type FontRecord = Readonly<components["schemas"]["FontDto"]>;
export type FontFile = Readonly<components["schemas"]["FontFileDto"]>;
export type FontUploadTarget = Readonly<components["schemas"]["BeginUploadResponseDto"]>;
export type SelectedFont = Readonly<components["schemas"]["SelectedFontDto"]>;
export type FontRoleHint = SelectedFont["roles"][number];
/** Null: nobody chose, so the AI may use every font. */
export type FontSelection = readonly SelectedFont[] | null;

export const FONT_ROLE_HINTS = [
  "captions",
  "titles",
  "keywords",
  "metadata",
] as const satisfies readonly FontRoleHint[];

/** The type can also be a web font. The API refuses that with a code. */
export interface FontDeclaration {
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
}

export type FontRejectionCode = components["schemas"]["FontRejectionDto"]["code"];
/** Every verdict of the API on a font. The compiler refuses a missing or unknown code. */
const REJECTIONS: Record<FontRejectionCode, true> = {
  empty_font: true,
  file_size_limit_exceeded: true,
  unsupported_format: true,
  compressed_font_unsupported: true,
  format_mismatch: true,
  malformed_font: true,
  checksum_mismatch: true,
  table_limit_exceeded: true,
  missing_table: true,
  variable_font_unsupported: true,
  resource_limit_exceeded: true,
  unusable_metadata: true,
};
export const isFontRejection = (code: unknown): code is FontRejectionCode =>
  typeof code === "string" && Object.hasOwn(REJECTIONS, code);

/** Failures that say nothing about the font itself. */
const REQUEST_FAILURES = {
  invalid_request: true,
  sign_in: true,
  forbidden: true,
  not_found: true,
  upload_mismatch: true,
  rate_limited: true,
  busy: true,
  storage_unavailable: true,
  unavailable: true,
} as const;
export type FontFailureCode = FontRejectionCode | keyof typeof REQUEST_FAILURES;
export const isFontFailure = (code: unknown): code is FontFailureCode =>
  isFontRejection(code) || (typeof code === "string" && Object.hasOwn(REQUEST_FAILURES, code));

export interface FontFailure {
  readonly ok: false;
  readonly status: number;
  readonly code: FontFailureCode;
  /** The API keeps the upload. The same request can be repeated after this time. */
  readonly retryAfterSeconds?: number;
}
export type FontResult<T> = { readonly ok: true; readonly data: T } | FontFailure;

export interface FontApi {
  list(projectId: string, signal?: AbortSignal): Promise<FontResult<readonly FontRecord[]>>;
  /** A temporary read URL of the validated font. */
  file(projectId: string, fontId: string, signal?: AbortSignal): Promise<FontResult<FontFile>>;
  beginUpload(projectId: string, font: FontDeclaration): Promise<FontResult<FontUploadTarget>>;
  /** Validates and registers the stored file. It can take most of a minute when busy. */
  completeUpload(projectId: string, font: FontDeclaration): Promise<FontResult<FontRecord>>;
  selection(projectId: string, signal?: AbortSignal): Promise<FontResult<FontSelection>>;
  saveSelection(
    projectId: string,
    fonts: readonly SelectedFont[],
  ): Promise<FontResult<FontSelection>>;
}
