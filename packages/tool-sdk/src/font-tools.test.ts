import assert from "node:assert/strict";
import { test } from "node:test";
import { FONT_ROLES, SetFontRole, Timeline, applyCommand, applyInverse } from "@editagent/domain";
import type { Pool } from "pg";
import { ToolExecutor, validateCommands, type ToolAuthority, type ToolCall } from "./executor.js";
import { registerFontTools } from "./font-tools.js";
import { PostgresToolAuthority } from "./infrastructure/postgres.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [FONT, FOREIGN] = [id(50), id(51)];
function setup() {
  const timeline = new Timeline(ids.timeline, ids.project, "0"),
    fonts = new Set([FONT]),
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
        );
      assert.deepEqual(commands, [SetFontRole(executionId, ids.timeline, { role, fontId })]);
      assert.equal((output as { basisSha256: string }).basisSha256, contentHash(before));
      const applied = applyCommand(s.timeline, commands[0]);
      assert.deepEqual(applied.timeline.fontRolesV1, { [role]: fontId });
      assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);
    }
  assert.deepEqual(s.timeline.toSnapshot(), before, "The proposal itself changes nothing");
  // A default font is in no registry, so nothing is asked about it.
  assert.deepEqual([...new Set(s.asked)], [`${FONT} project.read`]);
});

test("a font of another project is refused before anything is reserved", async () => {
  const s = setup();
  for (const fontId of [FOREIGN, "helvetica"]) {
    const executionId = id(fontId === FOREIGN ? 100 : 101);
    await assert.rejects(
      s.executor.executeWithIdentity(executionId, call({ role: "captions", fontId })),
      refused("denied"),
    );
    // "rejected" is the outcome before a reservation. Later it is "failed".
    const record = (await s.audit.get(executionId))!;
    assert.deepEqual([record.outcome, record.costBasis], ["rejected", "none"]);
  }
  assert.equal(s.audit.started.size, 0);
});

test("a font that leaves the project while the tool runs is refused with its command", async () => {
  const s = setup(),
    tool = s.registry.lookup("editing.set-font-role", "1.0.0"),
    command = SetFontRole(id(100), ids.timeline, { role: "titles", fontId: FONT });
  const proposal = { commands: [command] },
    request = call({});
  assert.equal((await validateCommands(tool, proposal, request, s.authority)).length, 1);
  s.fonts.clear();
  await assert.rejects(validateCommands(tool, proposal, request, s.authority), refused("denied"));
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
      s.executor.executeWithIdentity(id(n++), call(input)),
      refused("invalid_input"),
    );
});

test("the project authority finds a font only among the validated fonts of its project", async () => {
  const queries: string[] = [];
  const pool = {
    async query(sql: string, values: unknown[]) {
      queries.push(sql);
      if (sql.includes("project_memberships")) return { rows: [{ role: "editor" }] };
      assert.match(sql, /FROM fonts WHERE id=\$1 AND project_id=\$2/);
      const found = values[0] === FONT && values[1] === ids.project;
      return { rowCount: found ? 1 : 0, rows: [] };
    },
  } as unknown as Pool;
  const authority = new PostgresToolAuthority(pool, async () => setup().timeline),
    request = (fontId: string) =>
      authority.authorize(
        {
          callerId: ids.owner,
          projectId: ids.project,
          resource: { kind: "font", id: fontId },
        },
        ["project.read"],
      );
  await request(FONT);
  await assert.rejects(request(FOREIGN), refused("denied"));
  assert.equal(queries.length, 4);
  // A default font has no row, and a caller that asks about one made a mistake.
  await assert.rejects(request("cairo"));
  assert.equal(queries.length, 4);
});
