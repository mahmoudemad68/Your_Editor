import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { FONT_ROLES, fontStorageKey, MAX_FONT_BYTES, projectId, uuidV7 } from "@editagent/domain";
import { PermanentJobError } from "@editagent/job-queue";
import type { Pool } from "pg";
import type { IRenderFonts, ResolvedFont } from "../application/ports.js";

/** Project fonts of one render: at most one for each role. */
export const MAX_RENDER_FONTS = FONT_ROLES.length;
const URL_TTL_SECONDS = 60;
const FETCH_TIMEOUT_MS = 30_000;

interface FontRow {
  id: string;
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
 * Puts project fonts into a render workspace. The registry only has rows for validated fonts, so
 * a rejected upload cannot be named here. `project` is the durable Job subject, not a payload
 * value, and a font of another Project is unavailable. Default fonts are not staged: the executor
 * reads them from its own image.
 */
export class RenderFonts implements IRenderFonts {
  constructor(
    private readonly pool: Pick<Pool, "query">,
    private readonly sign: SignGet,
  ) {}

  async resolve(project: string, ids: readonly string[]): Promise<ResolvedFont[]> {
    uuidV7(project);
    if (new Set(ids).size !== ids.length || ids.length > MAX_RENDER_FONTS)
      throw new PermanentJobError("Invalid render font set.");
    if (ids.length === 0) return [];
    if (!ids.every((id) => /^[0-9a-f-]{36}$/.test(id)))
      throw new PermanentJobError("Render font is unavailable.");
    const { rows } = await this.pool.query<FontRow>(
      `SELECT f.id::text,f.format,f.content_sha256,f.byte_size,f.storage_key
      FROM fonts f JOIN projects p ON p.id=f.project_id
      WHERE f.project_id=$1 AND p.deleted_at IS NULL AND f.id=ANY($2::uuid[])`,
      [project, ids],
    );
    const found = new Map(rows.map((row) => [row.id, row]));
    return ids.map((id) => {
      const row = found.get(id);
      if (!row) throw new PermanentJobError("Render font is unavailable.");
      return describe(project, row);
    });
  }

  async stage(fonts: readonly ResolvedFont[], work: string, signal: AbortSignal): Promise<void> {
    const written = new Set<string>();
    for (const font of fonts) {
      signal.throwIfAborted();
      if (written.has(font.name)) continue;
      const bytes = await this.fetch(font, signal);
      await writeFile(path.join(work, font.name), bytes, { flag: "wx", mode: 0o600, signal });
      written.add(font.name);
    }
  }

  private async fetch(font: ResolvedFont, signal: AbortSignal): Promise<Buffer> {
    const response = await fetch(await this.sign(font.objectKey), {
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

/** The key is rebuilt from the Project, never taken from the row alone. */
function describe(project: string, row: FontRow): ResolvedFont {
  const { id, format, content_sha256: sha256, byte_size: byteSize } = row;
  if (
    (format !== "ttf" && format !== "otf") ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(byteSize) ||
    byteSize < 1 ||
    byteSize > MAX_FONT_BYTES ||
    row.storage_key !== fontStorageKey(projectId(project), sha256, format)
  )
    throw new PermanentJobError("Render font is untrusted.");
  return {
    fontId: id,
    sha256,
    byteSize,
    name: `${sha256}.${format}`,
    objectKey: row.storage_key,
  };
}
