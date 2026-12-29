import {
  Font,
  FontConflict,
  type FontId,
  type FontRepository,
  type FontSelection,
  fontSelection,
  type FontSnapshot,
  type Instant,
  instant,
  type ProjectId,
} from "@editagent/domain";
import { type Pool } from "pg";

type FontRow = Omit<FontSnapshot, "createdAt" | "updatedAt"> & {
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly storageKey: string;
};

const SELECT_FONTS = `SELECT id::text, project_id::text AS "projectId",
  display_filename AS "displayFilename", source_format AS "sourceFormat",
  source_sha256 AS "sourceSha256", format, content_sha256 AS "contentSha256",
  byte_size AS "byteSize", storage_key AS "storageKey", family, weights, styles, scripts, variable,
  license_description AS "licenseDescription", license_url AS "licenseUrl", tags, validator,
  created_at::text AS "createdAt", updated_at::text AS "updatedAt"
  FROM fonts WHERE project_id = $1`;

export class PostgresFontRepository implements FontRepository {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async find(project: ProjectId, id: FontId): Promise<Font | null> {
    return (await this.select(`${SELECT_FONTS} AND id = $2`, [project, id]))[0] ?? null;
  }

  async findBySource(project: ProjectId, sourceSha256: string): Promise<Font | null> {
    const found = await this.select(`${SELECT_FONTS} AND source_sha256 = $2`, [
      project,
      sourceSha256,
    ]);
    return found[0] ?? null;
  }

  async listByProject(project: ProjectId): Promise<readonly Font[]> {
    return this.select(`${SELECT_FONTS} ORDER BY created_at, id`, [project]);
  }

  async save(font: Font): Promise<void> {
    const row = font.toSnapshot();
    const result = await this.pool.query(
      `INSERT INTO fonts (id, project_id, display_filename, source_format, source_sha256, format,
         content_sha256, byte_size, storage_key, family, weights, styles, scripts, variable,
         license_description, license_url, tags, validator, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT ON CONSTRAINT fonts_source DO NOTHING`,
      [
        row.id,
        row.projectId,
        row.displayFilename,
        row.sourceFormat,
        row.sourceSha256,
        row.format,
        row.contentSha256,
        row.byteSize,
        font.storageKey,
        row.family,
        row.weights,
        row.styles,
        row.scripts,
        row.variable,
        row.licenseDescription,
        row.licenseUrl,
        row.tags,
        row.validator,
        row.createdAt.toString(),
        row.updatedAt.toString(),
      ],
    );
    if (result.rowCount !== 1) throw new FontConflict();
  }

  async saveTags(font: Font): Promise<void> {
    await this.pool.query(
      `UPDATE fonts SET tags = $3, updated_at = GREATEST(updated_at, $4::bigint)
       WHERE project_id = $1 AND id = $2`,
      [font.projectId, font.id, font.tags, font.updatedAt.toString()],
    );
  }

  async findSelection(project: ProjectId): Promise<FontSelection | null> {
    const { rows } = await this.pool.query<{ fonts: Record<string, string[]> }>(
      "SELECT fonts FROM project_font_selections WHERE project_id = $1",
      [project],
    );
    if (rows[0] === undefined) return null;
    return fontSelection(
      Object.entries(rows[0].fonts).map(([fontId, roles]) => ({ fontId, roles })),
    );
  }

  async saveSelection(project: ProjectId, selection: FontSelection, at: Instant): Promise<void> {
    await this.pool.query(
      `INSERT INTO project_font_selections (project_id, fonts, updated_at)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (project_id) DO UPDATE SET fonts = EXCLUDED.fonts,
         updated_at = GREATEST(project_font_selections.updated_at, EXCLUDED.updated_at)`,
      [
        project,
        JSON.stringify(Object.fromEntries(selection.map((font) => [font.fontId, font.roles]))),
        at.toString(),
      ],
    );
  }

  private async select(sql: string, values: readonly string[]): Promise<Font[]> {
    const { rows } = await this.pool.query<FontRow>(sql, [...values]);
    return rows.map(({ storageKey, ...row }) => {
      const font = Font.restore({
        ...row,
        createdAt: instant(row.createdAt),
        updatedAt: instant(row.updatedAt),
      });
      if (font.storageKey !== storageKey) throw new Error("Font storage key is inconsistent.");
      return font;
    });
  }
}
