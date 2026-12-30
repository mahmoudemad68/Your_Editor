import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FONT_IDS,
  FONT_ROLES,
  SetFontRole,
  Timeline,
  applyCommand,
  applyInverse,
} from "@editagent/domain";
import type { Pool } from "pg";
import { ToolExecutor, validateCommands, type ToolAuthority, type ToolCall } from "./executor.js";
import { fontRoleToolManifest, registerFontTools } from "./font-tools.js";
import { PostgresToolAuthority } from "./infrastructure/postgres.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [FONT, FOREIGN] = [id(50), id(51)];
function setup(captions?: string) {
  const empty = new Timeline(ids.timeline, ids.project, "0"),
    timeline = captions
      ? applyCommand(
          empty,
          SetFontRole(id(99), ids.timeline, { role: "captions", fontId: captions }),
        ).timeline
      : empty,
    // The answer of the project: which fonts the AI may use.
    fonts = new Set([...DEFAULT_FONT_IDS, FONT]),
    asked: string[] = [];
  const authority: ToolAuthority = {
    authorize: async ({ callerId, projectId, resource }, permissions) => {
      if (resource.kind === "font") asked.push(`${resource.id} ${permissions.join()}`);
      if (
        callerId !== ids.owner ||
        projectId !== ids.project ||
        (resource.kind === "font" && !fonts.has(resource.id))
      )
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const registry = registerFontTools(new ToolRegistry(), authority),
    audit = new MemoryAudit();
  return {
    timeline,
    fonts,
    asked,
    authority,
    registry,
    audit,
    executor: new ToolExecutor(registry, authority, audit),
  };
}
const call = (input: object): ToolCall => ({
  name: "editing.set-font-role",
  version: "1.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
  input,
});
const refused = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;

test("proposes one undoable command for every role, bound to the timeline it read", async () => {
  const s = setup(),
    before = s.timeline.toSnapshot();
  let n = 100;
  for (const role of FONT_ROLES)
    for (const fontId of ["cairo", FONT]) {
      const executionId = id(n++),
        { commands, output } = await s.executor.executeWithIdentity(
          executionId,
          call({ role, fontId }),
          "no_run",
        );
      assert.deepEqual(commands, [SetFontRole(executionId, ids.timeline, { role, fontId })]);
      assert.equal((output as { basisSha256: string }).basisSha256, contentHash(before));
      const applied = applyCommand(s.timeline, commands[0]);
      assert.deepEqual(applied.timeline.fontRolesV1, { [role]: fontId });
      assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);
    }
  assert.deepEqual(s.timeline.toSnapshot(), before, "The proposal itself changes nothing");
  // Nothing is taken for granted, also not a default font.
  assert.deepEqual([...new Set(s.asked)], ["cairo project.read", `${FONT} project.read`]);
});

test("a font of another project or outside the selection is refused before a reservation", async () => {
  const s = setup();
  s.fonts.delete("cairo");
  s.fonts.delete(FONT);
  for (const [n, fontId] of [FOREIGN, "helvetica", "cairo", FONT].entries()) {
    const executionId = id(100 + n);
    await assert.rejects(
      s.executor.executeWithIdentity(executionId, call({ role: "captions", fontId }), "no_run"),
      refused("denied"),
    );
    // "rejected" is the outcome before a reservation. Later it is "failed".
    const record = (await s.audit.get(executionId))!;
    assert.deepEqual([record.outcome, record.costBasis], ["rejected", "none"]);
  }
  assert.equal(s.audit.started.size, 0);
});

test("a font that is unticked while the tool runs is refused with its command", async () => {
  const s = setup(),
    tool = s.registry.lookup("editing.set-font-role", "1.0.0"),
    command = SetFontRole(id(100), ids.timeline, { role: "titles", fontId: FONT });
  const proposal = { commands: [command] },
    request = call({});
  assert.equal((await validateCommands(tool, proposal, request, s.authority)).length, 1);
  s.fonts.clear();
  await assert.rejects(validateCommands(tool, proposal, request, s.authority), refused("denied"));
});

test("a role keeps a font that was unticked later, and only a new assignment of it is refused", async () => {
  const s = setup(FONT);
  s.fonts.delete(FONT);
  // Other edits of the timeline still work, also of another role.
  const { commands } = await s.executor.executeWithIdentity(
    id(100),
    call({ role: "titles", fontId: "inter" }),
    "no_run",
  );
  const applied = applyCommand(s.timeline, commands[0]);
  assert.deepEqual(applied.timeline.fontRolesV1, { captions: FONT, titles: "inter" });
  await assert.rejects(
    s.executor.executeWithIdentity(id(101), call({ role: "titles", fontId: FONT }), "no_run"),
    refused("denied"),
  );
  // Undo restores what the person had. It is no new choice of the AI.
  const replaced = applyCommand(
    s.timeline,
    SetFontRole(id(102), ids.timeline, { role: "captions", fontId: "inter" }),
  );
  assert.deepEqual(applyInverse(replaced.timeline, replaced.inverse).fontRolesV1, {
    captions: FONT,
  });
});

test("the input is a role and a font ID and nothing else", async () => {
  const s = setup();
  let n = 100;
  for (const input of [
    {},
    { role: "captions" },
    { role: "body", fontId: "cairo" },
    { role: "captions", fontId: "/usr/share/fonts/evil.ttf" },
    { role: "captions", fontId: "https://example.com/font.ttf" },
    { role: "captions", fontId: "Noto Sans Arabic" },
    { role: "captions", fontId: "cairo\n" },
    { role: "captions", fontId: "cairo", url: "https://example.com/font.ttf" },
  ])
    await assert.rejects(
      s.executor.executeWithIdentity(id(n++), call(input), "no_run"),
      refused("invalid_input"),
    );
});

test("the project authority admits a font of the project that the AI may use", async () => {
  // Plays the database: the fonts of the project, and what a person saved, or null.
  let selected: string[] | null = null;
  const pool = {
    async query(sql: string, [first, second]: string[]) {
      if (sql.includes("project_memberships")) return { rows: [{ role: "editor" }] };
      assert.match(sql, /project_id=p\.id WHERE p\.id=\$2 AND|f\.id=\$1 AND f\.project_id=\$2 AND/);
      assert.match(sql, /AND \(s\.project_id IS NULL OR s\.fonts \? (\$1::text|f\.id::text)\)$/);
      const known = sql.includes("FROM projects") || first === FONT;
      const found =
        known && second === ids.project && (selected === null || selected.includes(first!));
      return { rowCount: found ? 1 : 0, rows: [] };
    },
  } as unknown as Pool;
  const authority = new PostgresToolAuthority(pool, async () => setup().timeline);
  const admitted = async () => {
    const result: string[] = [];
    for (const fontId of [...DEFAULT_FONT_IDS, FONT, FOREIGN])
      await authority
        .authorize(
          {
            callerId: ids.owner,
            projectId: ids.project,
            resource: { kind: "font", id: fontId },
          },
          ["project.read"],
        )
        .then(
          () => result.push(fontId),
          (error: unknown) => assert.ok(refused("denied")(error)),
        );
    return result;
  };
  assert.deepEqual(await admitted(), [...DEFAULT_FONT_IDS, FONT], "Nobody chose: every font");
  selected = ["inter", FOREIGN];
  assert.deepEqual(await admitted(), ["inter"]);
  selected = [FONT];
  assert.deepEqual(await admitted(), [FONT]);
  selected = [];
  assert.deepEqual(await admitted(), []);
  // Only a font may have a name instead of an ID.
  await assert.rejects(
    authority.authorize(
      {
        callerId: ids.owner,
        projectId: ids.project,
        resource: { kind: "asset", id: "inter" },
      },
      ["project.read"],
    ),
  );
});

test("the tool description names no font, so it cannot reveal one that is not selected", () => {
  const manifest = JSON.stringify(fontRoleToolManifest());
  for (const fontId of DEFAULT_FONT_IDS) assert.ok(!manifest.includes(fontId));
});
