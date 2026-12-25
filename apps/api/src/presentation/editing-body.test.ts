import assert from "node:assert/strict";
import { test } from "node:test";
import {
  editingBody,
  EDITING_UUID,
  EDITING_HASH,
  EDITING_TIME,
  EDITING_REQUEST,
} from "./editing-body.js";
import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import { userId } from "@editagent/domain";
import type { TimelineExports } from "../application/timeline-exports.js";
import { bindActor } from "./actor.js";
import { TimelineExportsController } from "./timeline-exports.controller.js";
const id = "018f6b6e-7c3a-7000-8000-000000000001";
test("editing bodies admit only exact bounded fields and canonical values", () => {
  assert.deepEqual(
    editingBody(
      { clipId: id, startUs: "0", endUs: "1000000" },
      {
        clipId: EDITING_UUID,
        startUs: EDITING_TIME,
        endUs: EDITING_TIME,
      },
    ),
    { clipId: id, startUs: "0", endUs: "1000000" },
  );
  for (const body of [
    null,
    [],
    {},
    { clipId: id, actorId: id },
    { clipId: id + "\n" },
    { clipId: "../source" },
    { clipId: 3 },
  ])
    assert.throws(() => editingBody(body, { clipId: EDITING_UUID }), /Invalid editing parameters/);
  for (const [pattern, invalid] of [
    [EDITING_TIME, "01"],
    [EDITING_TIME, "1e6"],
    [EDITING_TIME, "100\n"],
    [EDITING_HASH, "a".repeat(64) + "\n"],
    [EDITING_REQUEST, "req_" + "a".repeat(32) + "\n"],
  ] as const)
    assert.throws(() => editingBody({ value: invalid }, { value: pattern }));
});

test("a render takes a closed loudness target and passes it on unchanged", () => {
  const started: unknown[][] = [],
    controller = new TimelineExportsController({
      start: (...args: unknown[]) => started.push(args),
    } as unknown as TimelineExports),
    id = "018f6b6e-7c3a-7000-8000-000000000001",
    body = { stateSha256: "a".repeat(64), requestId: "req_" + "b".repeat(32) },
    loudness = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 },
    request = {};
  bindActor(request, userId(id));
  const start = (value: unknown) => controller.start(id, id, value, request);
  start(body);
  start({ ...body, profile: "preview", loudness });
  assert.deepEqual(
    started.map((args) => args.slice(5)),
    [
      ["final", undefined],
      ["preview", loudness],
    ],
  );
  for (const bad of [
    null,
    undefined,
    "-14",
    [loudness],
    { ...loudness, integratedLufs: "-14" },
    { ...loudness, maxTruePeakDbtp: 1 },
    { ...loudness, filter: "volume=9" },
  ])
    assert.throws(() => start({ ...body, loudness: bad }), BadRequestException);
  assert.throws(() => start({ ...body, loudness, codec: "aac" }), BadRequestException);
  for (const raw of [null, "loudness", [loudness]])
    assert.throws(() => start(raw), BadRequestException);
  assert.equal(started.length, 2);
});

test("contact sheets need a signed-in caller and valid identities", () => {
  const read: unknown[][] = [],
    controller = new TimelineExportsController({
      contactSheets: (...args: unknown[]) => read.push(args),
    } as unknown as TimelineExports),
    id = "018f6b6e-7c3a-7000-8000-000000000001",
    request = {};
  assert.throws(() => controller.contactSheets(id, id, request), UnauthorizedException);
  bindActor(request, userId(id));
  assert.throws(() => controller.contactSheets(id, "../other", request));
  assert.equal(read.length, 0);
  controller.contactSheets(id, id, request);
  assert.deepEqual(read, [[id, id, id]]);
});
