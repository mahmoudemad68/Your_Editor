/** Use case rules on in-memory ports. PostgreSQL locking is in timeline-silence.integration.test. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DomainError,
  Project,
  applyCommand,
  applyInverse,
  instant,
  projectId,
  userId,
} from "@editagent/domain";
import {
  ASSET,
  CLIP,
  fixtureId,
  silenceEvidence,
  silenceTimeline,
  storedTimeline,
} from "../fixtures/silence-timeline.js";
import { InMemoryProjectRepository } from "./in-memory-project-repository.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import { SilenceReviewConflict, type SilenceEvidence } from "./silence-review.js";
import { TimelineConflict, type StoredTimeline } from "./timeline-editor.js";
import {
  TimelineSilence,
  type SilenceConfirmation,
  type SilenceEditPort,
} from "./timeline-silence.js";

const OWNER = userId(fixtureId(50)),
  EDITOR = userId(fixtureId(51)),
  VIEWER = userId(fixtureId(52)),
  STRANGER = userId(fixtureId(53)),
  PROJECT = projectId(fixtureId(2)),
  TIMELINE = fixtureId(1),
  NOW = instant(1000n);

async function world() {
  const projects = new InMemoryProjectRepository();
  await projects.save(
    Project.create(PROJECT, "Demo", OWNER, NOW)
      .grantMembership(OWNER, EDITOR, "editor", NOW)
      .grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  let stored: StoredTimeline = silenceTimeline(),
    evidence: SilenceEvidence | null = silenceEvidence({ asset: ASSET }),
    ids = 200;
  const receipts: {
    id: string;
    actor: string;
    requestId: string;
    input: string;
    confirmation: SilenceConfirmation;
    inverse: unknown;
    result: string;
    status: "committed" | "undone";
  }[] = [];
  const port: SilenceEditPort = {
    async evidence() {
      return evidence;
    },
    async commit(edit, decide) {
      const prior = receipts.find((r) => r.actor === edit.actor && r.requestId === edit.requestId);
      if (prior) {
        if (prior.input !== edit.inputSha256) throw new SilenceReviewConflict("request_reused");
        return { stored, commandId: prior.id, confirmation: prior.confirmation };
      }
      const { command, confirmation } = await decide(stored, async () => evidence),
        applied = applyCommand(stored.timeline, command);
      stored = storedTimeline(applied.timeline);
      receipts.push({
        id: command.id,
        actor: edit.actor,
        requestId: edit.requestId,
        input: edit.inputSha256,
        confirmation,
        inverse: applied.inverse,
        result: stored.stateSha256,
        status: "committed",
      });
      return { stored, commandId: command.id, confirmation };
    },
    async undo(actor, _project, _timeline, id, expected) {
      const receipt = receipts.find((r) => r.id === id && r.actor === actor);
      if (receipt?.status !== "committed" || receipt.result !== expected)
        throw new TimelineConflict();
      receipt.status = "undone";
      return (stored = storedTimeline(applyInverse(stored.timeline, receipt.inverse)));
    },
    async history(actor, _project, _timeline, state) {
      return receipts.map((r) => ({
        id: r.id,
        status: r.status,
        createdAt: "2026-01-01T00:00:00.000Z",
        confirmation: r.confirmation,
        undoable: r.actor === actor && r.status === "committed" && r.result === state,
      }));
    },
  };
  const silence = new TimelineSilence(
    projects,
    {
      async load() {
        return stored;
      },
      async save() {
        throw new Error("Reviewed silence never uses the plain snapshot write.");
      },
    },
    port,
    () => fixtureId(ids++),
  );
  const propose = (actor = OWNER, paddingUs?: string) =>
    silence.propose(actor, PROJECT, TIMELINE, {
      clipId: CLIP,
      ...(paddingUs === undefined ? {} : { paddingUs }),
    });
  const confirm = (
    proposal: Awaited<ReturnType<typeof propose>>,
    confirmedIds: string[],
    actor = OWNER,
    requestId = fixtureId(ids++),
  ) =>
    silence.apply(actor, PROJECT, TIMELINE, {
      requestId,
      stateSha256: proposal.stateSha256,
      analysisSha256: proposal.analysisSha256,
      clipId: proposal.clipId,
      paddingUs: proposal.paddingUs,
      confirmedIds,
    });
  return {
    silence,
    propose,
    confirm,
    receipts,
    current: () => stored,
    setTimeline: (next: StoredTimeline) => (stored = next),
    setEvidence: (next: SilenceEvidence | null) => (evidence = next),
  };
}
const refusal = (code: string) => (error: unknown) =>
  error instanceof SilenceReviewConflict && error.code === code;

test("proposing changes nothing; confirming a subset is one edit that undo restores exactly", async () => {
  const w = await world(),
    before = w.current(),
    proposal = await w.propose();
  assert.deepEqual(proposal, await w.propose());
  assert.equal(w.current(), before);
  assert.equal(proposal.mode, "creator-reviewed");
  assert.equal(proposal.cuts.length, 3);
  assert.deepEqual(proposal.cuts[1]!.timeline, { startUs: "2120000", endUs: "3880000" });
  // The creator deselected the middle silence.
  const kept = [proposal.cuts[2]!.id, proposal.cuts[0]!.id],
    applied = await w.confirm(proposal, kept);
  assert.equal(applied.cutCount, 2);
  assert.equal(applied.removedUs, "2640000");
  assert.equal(applied.timeline.composition.durationUs, "7360000");
  assert.deepEqual(
    w.receipts.map((r) => [r.actor, r.confirmation.mode, r.confirmation.cuts.map((c) => c.id)]),
    [[OWNER, "creator-reviewed", [proposal.cuts[0]!.id, proposal.cuts[2]!.id]]],
  );
  const [entry] = await w.silence.history(OWNER, PROJECT, TIMELINE);
  assert.equal(entry!.undoable, true);
  assert.equal((await w.silence.history(EDITOR, PROJECT, TIMELINE))[0]!.undoable, false);
  const undone = await w.silence.undo(
    OWNER,
    PROJECT,
    TIMELINE,
    applied.commandId,
    applied.stateSha256,
  );
  assert.deepEqual(undone, {
    timeline: before.timeline.toSnapshot(),
    stateSha256: before.stateSha256,
  });
});

test("a repeated confirmation returns the same edit, and its identity cannot be reused", async () => {
  const w = await world(),
    proposal = await w.propose(),
    [a, b] = proposal.cuts.map((c) => c.id) as [string, string],
    request = fixtureId(90),
    first = await w.confirm(proposal, [a, b], OWNER, request);
  assert.deepEqual(await w.confirm(proposal, [b, a], OWNER, request), first);
  assert.equal(w.receipts.length, 1);
  await assert.rejects(w.confirm(proposal, [a], OWNER, request), refusal("request_reused"));
});

test("a changed timeline or analysis makes the proposal stale", async () => {
  const w = await world(),
    proposal = await w.propose(),
    ids = [proposal.cuts[0]!.id],
    original = w.current();
  const changed = silenceTimeline((s) => {
    s.tracks[0]!.clips[0]!.volumeDb = -3;
  });
  w.setTimeline(changed);
  await assert.rejects(w.confirm(proposal, ids), refusal("stale_proposal"));
  assert.equal(w.current(), changed);
  w.setTimeline(original);
  for (const next of [null, silenceEvidence({ asset: ASSET, words: [[4_200_000, 5_800_000]] })]) {
    w.setEvidence(next);
    await assert.rejects(w.confirm(proposal, ids), refusal("stale_proposal"));
  }
  assert.equal(w.receipts.length, 0);
});

test("tampered IDs and a padding other than the proposal's change nothing", async () => {
  const w = await world(),
    proposal = await w.propose(),
    ids = proposal.cuts.map((c) => c.id);
  await assert.rejects(w.confirm(proposal, ["0".repeat(64)]), DomainError);
  await assert.rejects(w.confirm({ ...proposal, paddingUs: "150000" }, ids), DomainError);
  await assert.rejects(w.confirm({ ...proposal, paddingUs: "0" }, ids), DomainError);
  await assert.rejects(w.propose(OWNER, "49999"), DomainError);
  assert.equal(w.receipts.length, 0);
});

test("editors confirm, viewers only read, strangers learn nothing", async () => {
  const w = await world(),
    proposal = await w.propose(VIEWER),
    ids = [proposal.cuts[0]!.id];
  await assert.rejects(w.confirm(proposal, ids, VIEWER), ProjectForbiddenError);
  await assert.rejects(w.propose(STRANGER), ProjectNotFoundError);
  await assert.rejects(w.confirm(proposal, ids, STRANGER), ProjectNotFoundError);
  await assert.rejects(w.silence.history(STRANGER, PROJECT, TIMELINE), ProjectNotFoundError);
  const applied = await w.confirm(proposal, ids, EDITOR);
  const undo = (actor: typeof OWNER) =>
    w.silence.undo(actor, PROJECT, TIMELINE, applied.commandId, applied.stateSha256);
  await assert.rejects(undo(VIEWER), ProjectForbiddenError);
  await assert.rejects(undo(STRANGER), ProjectNotFoundError);
  // Undo is personal, as for captions.
  await assert.rejects(undo(OWNER), refusal("not_undoable"));
  assert.equal((await w.silence.history(VIEWER, PROJECT, TIMELINE))[0]!.undoable, false);
  await undo(EDITOR);
});
