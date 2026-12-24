import {
  type Font,
  FontConflict,
  type FontId,
  type FontRepository,
  type ProjectId,
} from "@editagent/domain";

/** For use-case tests and document generation. */
export class InMemoryFontRepository implements FontRepository {
  readonly rows = new Map<string, Font>();

  async find(project: ProjectId, id: FontId): Promise<Font | null> {
    const font = this.rows.get(id);
    return font?.projectId === project ? font : null;
  }

  async findBySource(project: ProjectId, sourceSha256: string): Promise<Font | null> {
    return (
      (await this.listByProject(project)).find((font) => font.sourceSha256 === sourceSha256) ?? null
    );
  }

  async listByProject(project: ProjectId): Promise<readonly Font[]> {
    return [...this.rows.values()].filter((font) => font.projectId === project);
  }

  async save(font: Font): Promise<void> {
    if (await this.findBySource(font.projectId, font.sourceSha256)) throw new FontConflict();
    this.rows.set(font.id, font);
  }

  async saveTags(font: Font): Promise<void> {
    this.rows.set(font.id, font);
  }
}
