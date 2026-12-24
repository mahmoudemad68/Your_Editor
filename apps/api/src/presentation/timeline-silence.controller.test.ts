import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { userId } from "@editagent/domain";
import { bindActor } from "./actor.js";
import { TimelineSilenceController } from "./timeline-silence.controller.js";
import type { TimelineSilence } from "../application/timeline-silence.js";

const id = "018fe277-6ec0-7000-8000-218222000000",
  hash = "a".repeat(64);
function setup() {
  const calls: unknown[] = [],
    record = async (...args: unknown[]) => void calls.push(args.slice(3)),
    controller = new TimelineSilenceController({
      propose: record,
      apply: record,
      undo: record,
      history: record,
    } as unknown as TimelineSilence),
    request = {};
  bindActor(request, userId(id));
  return { calls, controller, request };
}
const valid = {
  requestId: id,
  stateSha256: hash,
  analysisSha256: hash,
  clipId: id,
  paddingUs: "100000",
  confirmedIds: [hash],
};

test("a confirmation carries IDs and pins, and never a time range", async () => {
  const { calls, controller, request } = setup();
  await controller.apply(id, id, valid, request);
  assert.deepEqual(calls, [[valid]]);
  for (const body of [
    null,
    [],
    { ...valid, ranges: [{ startUs: "0", endUs: "100000" }] },
    { ...valid, actorId: id },
    { ...valid, confirmedIds: undefined },
    { ...valid, confirmedIds: [] },
    { ...valid, confirmedIds: hash },
    { ...valid, confirmedIds: [hash, hash] },
    { ...valid, confirmedIds: [hash + "\n"] },
    { ...valid, confirmedIds: [{ startUs: "0" }] },
    { ...valid, confirmedIds: Array.from({ length: 101 }, (_, i) => String(i).padStart(64, "0")) },
    { ...valid, paddingUs: 100000 },
    { ...valid, paddingUs: "-1" },
    { ...valid, stateSha256: "x" },
  ])
    assert.throws(() => controller.apply(id, id, body, request), /Invalid editing parameters/);
  assert.equal(calls.length, 1);
});

test("a proposal takes a clip and an optional padding only", async () => {
  const { calls, controller, request } = setup();
  await controller.propose(id, id, { clipId: id }, request);
  await controller.propose(id, id, { clipId: id, paddingUs: "50000" }, request);
  assert.deepEqual(calls, [[{ clipId: id }], [{ clipId: id, paddingUs: "50000" }]]);
  for (const query of [{}, { clipId: [id, id] }, { clipId: id, startUs: "0" }])
    assert.throws(() => controller.propose(id, id, query, request), /Invalid editing parameters/);
});

test("every route needs a signed-in actor", () => {
  const { controller } = setup();
  assert.throws(() => controller.propose(id, id, { clipId: id }, {}), /Sign in/);
  assert.throws(() => controller.history(id, id, {}), /Sign in/);
  assert.throws(() => controller.apply(id, id, valid, {}), /Sign in/);
  assert.throws(() => controller.undo(id, id, id, { stateSha256: hash }, {}), /Sign in/);
});
