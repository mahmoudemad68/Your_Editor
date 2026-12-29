import type {
  FontApi,
  FontDeclaration,
  FontFailureCode,
  FontRecord,
  FontResult,
} from "../../contracts/fonts-port";
import type { HashOptions } from "../sha256-file";
import { putSignedObject, type SignedPutRequest, type SignedPutResult } from "../signed-upload";

/** WOFF is not listed: the API refuses it. A person can still choose one through "All files". */
export const FONT_ACCEPT = ".ttf,.otf,font/ttf,font/otf";
/** Matches MAX_FONT_UPLOAD_BYTES. The web package cannot import the domain package. */
export const MAX_FONT_BYTES = 8 * 1024 * 1024;

const TYPES: Readonly<Record<string, string>> = {
  ttf: "font/ttf",
  otf: "font/otf",
  // Declared as they are, so that the API answers with the reason.
  woff: "font/woff",
  woff2: "font/woff2",
};

export interface FontUploadPorts {
  readonly api: FontApi;
  readonly hashFile: (file: Blob, options?: HashOptions) => Promise<string>;
  readonly putObject?: (request: SignedPutRequest) => Promise<SignedPutResult>;
}

/** Hashes, stores and validates one font. The API decides about its content. */
export async function uploadFont(
  { api, hashFile, putObject = putSignedObject }: FontUploadPorts,
  projectId: string,
  file: File,
  onChecking: () => void,
): Promise<FontResult<FontRecord>> {
  const refuse = (code: FontFailureCode, status = 0) => ({ ok: false, status, code }) as const;
  if (file.size === 0) return refuse("empty_font");
  if (file.size > MAX_FONT_BYTES) return refuse("file_size_limit_exceeded");
  // Browsers report many types for fonts, or none, so the extension comes first.
  const mimeType =
    TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ??
    Object.values(TYPES).find((type) => type === file.type);
  if (mimeType === undefined) return refuse("unsupported_format");
  try {
    const font: FontDeclaration = {
      filename: file.name,
      mimeType,
      byteSize: file.size,
      sha256: await hashFile(file),
    };
    const begun = await api.beginUpload(projectId, font);
    if (!begun.ok) return begun;
    const stored = await putObject({
      url: begun.data.uploadUrl,
      headers: begun.data.requiredHeaders,
      body: file,
    });
    // 412: the same file already waits there, for example after a busy answer.
    if (!stored.ok && stored.status !== 412) return refuse("storage_unavailable", stored.status);
    onChecking();
    return await api.completeUpload(projectId, font);
  } catch {
    return refuse("unavailable");
  }
}
