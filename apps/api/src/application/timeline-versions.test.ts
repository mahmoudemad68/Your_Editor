/** Access rules on an in-memory port. The undo stack is in timeline-versions.integration.test. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError, Project, instant, projectId, userId } from "@editagent/domain";
import { fixtureId, silenceTimeline } from "../fixtures/silence-timeline.js";
import { InMemoryProjectRepository } from "./in-memory-project-repository.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import {
  TimelineVersions,
  type TimelineMove,
  type TimelineStep,
  type TimelineVersion,
} from "./timeline-versions.js";

const OWNER = userId(fixtureId(50)),
  EDITOR = userId(fixtureId(51)),
  VIEWER = userId(fixtureId(52)),
  STRANGER = userId(fixtureId(53)),
  PROJECT = projectId(fixtureId(2)),
  TIMELINE = fixtureId(1),
  RUN = fixtureId(60),
  NOW = instant(1000n);

async function world(undo: TimelineStep | null = { authors: [] }) {
  const projects = new InMemoryProjectRepository();
  await projects.save(
    Project.create(PROJECT, "Demo", OWNER, NOW)
      .grantMembership(OWNER, EDITOR, "editor", NOW)
      .grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  const stored = silenceTimeline(),
    moves: [string, TimelineMove][] = [];
  const version = (number: number, author: TimelineVersion["author"]): TimelineVersion => ({
    version: number,
    kind: "edit",
    author,
    commands: ["TrimClip"],
    sourceVersion: null,
    stateSha256: stored.stateSha256,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const all = [version(2, { kind: "agent", runId: RUN }), version(1, { kind: "user", id: EDITOR })];
  const versions = new TimelineVersions(projects, {
    async history(_project, timeline) {
      return timeline === TIMELINE
        ? { stateSha256: stored.stateSha256, currentVersion: 2, undo, redo: null, versions: all }
        : null;
    },
    async read(_project, timeline, number) {
      const found = all.find((v) => v.version === number);
      return timeline === TIMELINE && found ? { version: found, timeline: stored.timeline } : null;
    },
    async move(actor, _project, _timeline, _expected, move) {
      moves.push([actor, move]);
      return { stored, version: 3 };
    },
  });
  return { versions, moves, hash: stored.stateSha256 };
}

test("members read the history, which tells only the caller's own versions apart", async () => {
  const { versions } = await world();
  const authors = async (actor: typeof OWNER) =>
    (await versions.list(actor, PROJECT, TIMELINE, null)).versions.map((v) => v.author);
  assert.deepEqual(await authors(VIEWER), [
    { kind: "agent", self: false, agentRunId: RUN },
    { kind: "user", self: false, agentRunId: null },
  ]);
  assert.equal((await authors(EDITOR))[1]!.self, true);
  assert.equal(JSON.stringify(await authors(OWNER)).includes(EDITOR), false);
  assert.equal((await versions.read(VIEWER, PROJECT, TIMELINE, 1)).version, 1);
  assert.equal((await versions.diff(VIEWER, PROJECT, TIMELINE, 2)).from, 1);
  await assert.rejects(versions.diff(VIEWER, PROJECT, TIMELINE, 1), DomainError);
});

test("whether undo is possible depends on the role and on whose personal edit is next", async () => {
  const canUndo = async (undo: TimelineStep | null, actor: typeof OWNER) =>
    (await (await world(undo)).versions.list(actor, PROJECT, TIMELINE, null)).canUndo;
  assert.equal(await canUndo({ authors: [] }, OWNER), true);
  assert.equal(await canUndo({ authors: [] }, VIEWER), false);
  assert.equal(await canUndo({ authors: [EDITOR] }, EDITOR), true);
  assert.equal(await canUndo({ authors: [EDITOR] }, OWNER), false);
  assert.equal(await canUndo({ authors: [EDITOR, OWNER] }, OWNER), false);
  assert.equal(await canUndo(null, OWNER), false);
});

test("owners and editors move, viewers do not, and strangers learn nothing", async () => {
  const { versions, moves, hash } = await world();
  for (const move of [
    { kind: "undo" },
    { kind: "redo" },
    { kind: "restore", version: 1 },
  ] as const) {
    const run = (actor: typeof OWNER, timeline = TIMELINE) =>
      versions.move(actor, PROJECT, timeline, hash, move);
    await assert.rejects(run(VIEWER), ProjectForbiddenError);
    await assert.rejects(run(STRANGER), ProjectNotFoundError);
    await assert.rejects(run(OWNER, fixtureId(99)), ProjectNotFoundError);
    assert.equal((await run(OWNER)).version, 3);
    await run(EDITOR);
  }
  assert.equal(moves.length, 6);
  for (const read of [
    versions.list(STRANGER, PROJECT, TIMELINE, null),
    versions.read(STRANGER, PROJECT, TIMELINE, 1),
    versions.diff(STRANGER, PROJECT, TIMELINE, 2),
    versions.list(OWNER, PROJECT, fixtureId(99), null),
    versions.read(OWNER, PROJECT, TIMELINE, 3),
  ])
    await assert.rejects(read, ProjectNotFoundError);
});
