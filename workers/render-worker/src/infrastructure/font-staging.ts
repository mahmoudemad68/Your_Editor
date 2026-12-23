import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { fontStorageKey, MAX_FONT_BYTES, projectId, uuidV7 } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont } from "@editagent/font-core";
import { PermanentJobError } from "@editagent/job-queue";
import type { Pool } from "pg";
import type { StagedFile } from "../application/ports.js";

/** Fonts of one render, project and default together. */
export const MAX_RENDER_FONTS = 8;
const URL_TTL_SECONDS = 60;
const FETCH_TIMEOUT_MS = 30_000;

/** A verified local font file. `name` is its SHA-256 and extension. */
export interface StagedFont extends StagedFile {
  readonly fontId: string;
  readonly family: string;
}

interface FontRow {
  id: string;
  family: string;
  format: string;
  content_sha256: string;
  byte_size: number;
  storage_key: string;
}

/** A short-lived GET URL for one object. */
export type SignGet = (key: string) => Promise<string>;

export function signedGets(client: S3Client, bucket: string): SignGet {
  return (key) =>
    getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
      expiresIn: URL_TTL_SECONDS,
    });
}

/**
 * Puts fonts into a render workspace. The registry only has rows for validated fonts, so a
 * rejected upload cannot be named here. `project` is the durable Job subject, not a payload
 * value, and a font of another Project is unavailable. Default fonts come from the image.
 */
export class RenderFonts {
  constructor(
    private readonly pool: Pick<Pool, "query">,
    private readonly sign: SignGet,
  ) {}

  async stage(
    project: string,
    ids: readonly string[],
    work: string,
    signal: AbortSignal,
  ): Promise<StagedFont[]> {
    if (new Set(ids).size !== ids.length || ids.length > MAX_RENDER_FONTS)
      throw new PermanentJobError("Invalid render font set.");
    const rows = await this.rows(
      project,
      ids.filter((id) => !BUNDLED_FONTS.some((font) => font.id === id)),
    );
    const staged: StagedFont[] = [];
    const written = new Set<string>();
    for (const id of ids) {
      signal.throwIfAborted();
      const bundled = BUNDLED_FONTS.find((font) => font.id === id);
      const row = rows.get(id);
      if (!bundled && !row) throw new PermanentJobError("Render font is unavailable.");
      const font = bundled
        ? describe(id, bundled.metadata.family, bundled.format, bundled.sha256, bundled.byteSize)
        : describe(id, row!.family, row!.format, row!.content_sha256, row!.byte_size);
      if (!written.has(font.name)) {
        const bytes = bundled
          ? await readBundledFont(bundled)
          : await this.fetch(projectKey(project, row!), font, signal);
        await writeFile(path.join(work, font.name), bytes, { flag: "wx", mode: 0o600, signal });
        written.add(font.name);
      }
      staged.push(font);
    }
    return staged;
  }

  private async rows(project: string, ids: readonly string[]): Promise<Map<string, FontRow>> {
    uuidV7(project);
    if (ids.length === 0) return new Map();
    if (!ids.every((id) => /^[0-9a-f-]{36}$/.test(id)))
      throw new PermanentJobError("Render font is unavailable.");
    const { rows } = await this.pool.query<FontRow>(
      `SELECT f.id::text,f.family,f.format,f.content_sha256,f.byte_size,f.storage_key
      FROM fonts f JOIN projects p ON p.id=f.project_id
      WHERE f.project_id=$1 AND p.deleted_at IS NULL AND f.id=ANY($2::uuid[])`,
      [project, ids],
    );
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async fetch(key: string, font: StagedFont, signal: AbortSignal): Promise<Buffer> {
    const response = await fetch(await this.sign(key), {
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      // The signed URL is a credential, so it is not part of the message.
      if (response.status === 404) throw new PermanentJobError("Render font object is missing.");
      throw new Error(`Render font download failed with status ${response.status}.`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > font.byteSize) break;
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (size !== font.byteSize || createHash("sha256").update(bytes).digest("hex") !== font.sha256)
      throw new PermanentJobError("Render font checksum changed.");
    return bytes;
  }
}

function describe(
  fontId: string,
  family: string,
  format: string,
  sha256: string,
  byteSize: number,
): StagedFont {
  if (
    (format !== "ttf" && format !== "otf") ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(byteSize) ||
    byteSize < 1 ||
    byteSize > MAX_FONT_BYTES
  )
    throw new PermanentJobError("Render font is untrusted.");
  return { fontId, family, sha256, byteSize, name: `${sha256}.${format}` };
}

/** Rebuilt from the Project, never taken from the row alone. */
function projectKey(project: string, row: FontRow): string {
  const key = fontStorageKey(projectId(project), row.content_sha256, row.format as "ttf" | "otf");
  if (row.storage_key !== key) throw new PermanentJobError("Render font is untrusted.");
  return key;
}
