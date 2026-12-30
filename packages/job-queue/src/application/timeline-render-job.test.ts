import assert from "node:assert/strict";
import { test } from "node:test";
import { Timeline } from "@editagent/domain";
import { timelineRenderJob } from "./timeline-render-job.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const timeline = Timeline.restore({
  id: id(1),
  projectId: id(2),
  createdAt: "1",
  composition: {
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    durationUs: "2000000",
  },
  sources: [{ id: id(3), kind: "video", durationUs: "2000000" }],
  tracks: [
    {
      id: id(4),
      timelineId: id(1),
      kind: "video",
      transitions: [],
      clips: [
        {
          id: id(5),
          trackId: id(4),
          kind: "video",
          inPoint: "0",
          outPoint: "2000000",
          timelineStartUs: "0",
          sourceId: id(3),
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        },
      ],
    },
  ],
});

test("a timeline has one render job for a project, an actor and a request", () => {
  const requestId = `req_${"a".repeat(32)}`,
    input = {
      id: id(6),
      actor: id(7),
      timeline,
      requestId,
      profile: "final",
      renderVersion: "d".repeat(64),
    } as const;
  const job = timelineRenderJob(input);
  assert.deepEqual(
    [job.queueName, job.jobType, job.idempotencyKey, job.subject, job.timeoutMs, job.maxAttempts],
    [
      "render-remotion-v1",
      "render.remotion",
      `render:${id(2)}:${id(7)}:${requestId}`,
      { kind: "project", projectId: id(2) },
      600_000,
      3,
    ],
  );
  const { props, ...payload } = job.payload as { props: { timeline: unknown } };
  assert.deepEqual(payload, {
    schemaVersion: 1,
    compositionId: "TimelineV1",
    profile: "final",
    renderVersion: "d".repeat(64),
    correlationId: requestId,
  });
  assert.deepEqual(props.timeline, timeline.toSnapshot());
  assert.equal(timelineRenderJob({ ...input, profile: "preview" }).timeoutMs, 300_000);
});
