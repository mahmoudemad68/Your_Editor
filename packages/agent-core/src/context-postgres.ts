import { type Pool } from "pg";
import {
  DEFAULT_FONTS,
  FONT_SCRIPTS,
  FONT_STYLES,
  FONT_TAGS,
  Timeline,
  allowedFonts,
  fontSelection,
  type FontScript,
  type FontSelection,
  type FontStyle,
  type FontTag,
} from "@editagent/domain";
import {
  contentHash,
  PostgresToolAuthority,
  ToolError,
  audioToolManifests,
  brollToolManifest,
  captionToolManifests,
  editingToolManifests,
  fontRoleToolManifest,
  highlightToolManifest,
  readCreativeMemory,
  reframeToolManifest,
  selectMusicToolManifest,
  type ToolRegistry,
} from "@editagent/tool-sdk";
import {
  ContextError,
  MAX_CONTEXT_FONTS,
  validateContextRequest,
  type ContextRequest,
  type AgentContextSource,
  type ContextFont,
  type ContextSnapshot,
} from "./context.js";

/** Context contract v1 has no asset/render target binding. Match the complete
 * reviewed SDK manifests, not tool descriptions or a permissive permission test.
 * New tools/versions require explicit scope review before this allowlist grows. */
const timelineManifests = new Map(
  [
    ...editingToolManifests(),
    ...captionToolManifests(),
    ...audioToolManifests(),
    highlightToolManifest(),
    reframeToolManifest(),
    fontRoleToolManifest(),
    selectMusicToolManifest(),
    brollToolManifest(),
  ]
    .filter((m) =>
      [
        "editing.trim-video@1.0.0",
        "editing.split-video@1.0.0",
        "editing.remove-ranges@1.0.0",
        "editing.select-highlights@1.0.0",
        "editing.reframe-video@1.0.0",
        "editing.add-caption@1.0.0",
        "editing.update-caption-style@1.0.0",
        "editing.mix-audio@2.0.0",
        "editing.select-music@1.0.0",
        "editing.insert-broll@1.0.0",
        "editing.set-font-role@1.0.0",
      ].includes(`${m.name}@${m.version}`),
    )
    .map((m) => [`${m.name}@${m.version}`, contentHash(m)]),
);

export interface FontRow {
  id: string;
  family: string;
  weights: number[];
  styles: string[];
  scripts: string[];
  tags: string[];
}
/** What the AI may use in a project: its own validated fonts, newest first, then the default fonts,
 * without every font that a saved selection leaves out (US-408). */
export function contextFonts(
  rows: readonly FontRow[],
  selection: FontSelection | null,
): readonly ContextFont[] {
  // Fixed vocabularies in a fixed order, so equal fonts always give an equal context.
  const known = <T extends string>(all: readonly T[], values: readonly string[]) =>
    all.filter((value) => values.includes(value));
  const fonts: ContextFont[] = [
    ...rows.map((row) => ({
      id: row.id,
      origin: "project" as const,
      family: row.family,
      weights: row.weights,
      styles: known<FontStyle>(FONT_STYLES, row.styles),
      scripts: known<FontScript>(FONT_SCRIPTS, row.scripts),
      tags: known<FontTag>(FONT_TAGS, row.tags),
    })),
    ...DEFAULT_FONTS.map((font) => ({ ...font, origin: "default" as const })),
  ];
  return allowedFonts(fonts, selection);
}
export interface ContextToolPolicy {
  readonly pins: readonly { name: string; version: string }[];
  readonly creativity: readonly ContextRequest["creator"]["creativity"][];
}
/** No API/model-supplied grants. The trusted composition pins the registered
 * tool intersection; current Tool SDK authority rechecks every exposed tool. */
export class PostgresAgentContextSource implements AgentContextSource {
  private readonly policy: ContextToolPolicy;
  constructor(
    private readonly pool: Pool,
    private readonly registry: ToolRegistry,
    policy: ContextToolPolicy,
  ) {
    if (
      policy.pins.length > 32 ||
      policy.creativity.length < 1 ||
      policy.creativity.some((c) => !["conservative", "balanced", "creative"].includes(c))
    )
      throw new ContextError("invalid_policy");
    for (const p of policy.pins)
      try {
        const tool = registry.lookup(p.name, p.version);
        if (timelineManifests.get(`${p.name}@${p.version}`) !== tool.fingerprint)
          throw new ContextError("invalid_policy");
      } catch {
        throw new ContextError("invalid_policy");
      }
    this.policy = JSON.parse(JSON.stringify(policy)) as ContextToolPolicy;
  }
  async withSnapshot<T>(r: ContextRequest, read: (snapshot: ContextSnapshot) => T): Promise<T> {
    validateContextRequest(r);
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // FOR SHARE serializes revocation/deletion while protected context is built.
      const access = await db.query(
        "SELECT p.id FROM projects p JOIN project_memberships m ON m.project_id=p.id WHERE p.id=$1 AND m.user_id=$2 AND p.deleted_at IS NULL FOR SHARE OF p,m",
        [r.projectId, r.actorId],
      );
      if (access.rowCount !== 1) throw new ContextError("not_found");
      const run = (
        await db.query<{
          source_timeline_id: string | null;
          source_sha256: string | null;
          source_snapshot: unknown;
        }>(
          "SELECT source_timeline_id,source_sha256,source_snapshot FROM agent_runs WHERE id=$1 AND project_id=$2 AND actor_id=$3 FOR SHARE",
          [r.runId, r.projectId, r.actorId],
        )
      ).rows[0];
      if (!run) throw new ContextError("not_found");
      if (
        !run.source_timeline_id ||
        run.source_sha256 !== r.expectedSourceSha256 ||
        contentHash(run.source_snapshot) !== run.source_sha256
      )
        throw new ContextError("stale_source");
      const timeline = Timeline.restore(run.source_snapshot).toSnapshot();
      if (
        timeline.projectId !== r.projectId ||
        timeline.id !== run.source_timeline_id ||
        timeline.sources.length > 16
      )
        throw new ContextError("stale_source");
      const assets = await db.query<{
        id: string;
        content_sha256: string;
        document: unknown | null;
      }>(
        "SELECT m.id,m.content_sha256,a.document FROM media_assets m LEFT JOIN media_analyses a ON a.media_asset_id=m.id AND a.project_id=m.project_id AND a.source_sha256=m.content_sha256 WHERE m.project_id=$1 AND m.id=ANY($2::uuid[]) ORDER BY m.id FOR SHARE OF m",
        [r.projectId, timeline.sources.map((x) => x.id)],
      );
      // The credit of an asset is the record that this project uses it.
      const library = await db.query<{ id: string }>(
        "SELECT asset_id::text AS id FROM project_asset_credits WHERE project_id=$1 AND asset_id=ANY($2::uuid[]) ORDER BY asset_id",
        [r.projectId, timeline.sources.map((x) => x.id)],
      );
      if (assets.rows.length + library.rows.length !== timeline.sources.length)
        throw new ContextError("not_found");
      // Read once, so the project fonts and the default fonts follow the same choice.
      const chosen = (
        await db.query<{ fonts: Record<string, string[]> }>(
          "SELECT fonts FROM project_font_selections WHERE project_id=$1",
          [r.projectId],
        )
      ).rows[0];
      const selection = chosen
        ? fontSelection(Object.entries(chosen.fonts).map(([fontId, roles]) => ({ fontId, roles })))
        : null;
      // Only validated fonts have a row, and their content never changes. The selection comes before
      // the limit: otherwise newer fonts that are not selected would push out a selected one.
      const fonts = await db.query<FontRow>(
        "SELECT id::text,family,weights,styles,scripts,tags FROM fonts WHERE project_id=$1 AND ($3::text[] IS NULL OR id::text=ANY($3)) ORDER BY created_at DESC,id DESC LIMIT $2",
        [
          r.projectId,
          MAX_CONTEXT_FONTS - DEFAULT_FONTS.length,
          selection?.map((font) => font.fontId) ?? null,
        ],
      );
      if (!this.policy.creativity.includes(r.creator.creativity))
        throw new ContextError("invalid_policy");
      const authority = new PostgresToolAuthority(db as unknown as Pool, async (project, id) => {
        if (project !== r.projectId || id !== timeline.id) throw new ToolError("denied");
        return Timeline.restore(timeline);
      });
      const tools = [],
        visible = this.registry.discoverForLevel(r.creator.creativity);
      for (const pin of this.policy.pins) {
        const registered = this.registry.lookup(pin.name, pin.version);
        if (timelineManifests.get(`${pin.name}@${pin.version}`) !== registered.fingerprint)
          throw new ContextError("invalid_policy");
        const m = registered.manifest;
        if (!visible.includes(m)) continue;
        // This substrate supports existing timeline-scoped tools only. Other resource
        // consumers need their own bound, reviewed context policy before exposure.
        try {
          await authority.authorize(
            {
              callerId: r.actorId,
              projectId: r.projectId,
              resource: { kind: "timeline", id: timeline.id },
            },
            m.permissions,
          );
          tools.push(m);
        } catch (e) {
          if (!(e instanceof ToolError) || e.code !== "denied") throw e;
        }
      }
      const output = read({
        runId: r.runId,
        projectId: r.projectId,
        timeline,
        sourceSha256: run.source_sha256,
        analyses: assets.rows.map((a) => ({
          assetId: a.id,
          sourceSha256: a.content_sha256,
          document: a.document,
        })),
        library: library.rows.map((a) => a.id),
        tools,
        fonts: contextFonts(fonts.rows, selection),
        memory: await readCreativeMemory(db, r.projectId),
      });
      await db.query("COMMIT");
      return output;
    } catch (e) {
      await db.query("ROLLBACK");
      throw e instanceof ContextError ? e : new ContextError("unavailable");
    } finally {
      db.release();
    }
  }
}
