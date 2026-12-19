import { localizeWorkspaceMessage } from "../presentation/i18n";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorApi } from "../editor-contract";
import type { JobEventStream, JobStatusApi } from "../job-contract";
import type { MediaLibraryApi } from "../media-library-contract";
import type { ApiResult, ProjectApi } from "../project-contract";
import { analysisFixture, ANALYSIS_MEDIA, ANALYSIS_PROJECT } from "../analysis-test-fixture";
import { DEMO_FIXTURES } from "../infrastructure/demo/fixtures";
import { createLiveWorkspace, type LiveTransports } from "./live-capabilities";

const PROJECT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const MEDIA = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const TIMELINE = "018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f";
const signal = () => new AbortController().signal;

/** Transports that record every call; nothing reaches a network. */
function recordingTransports() {
  const calls: string[] = [];
  const ok = <T>(name: string, data: T) =>
    (async (..._args: unknown[]) => {
      calls.push(name);
      return { ok: true, data } as ApiResult<T>;
    }) as never;
  const timeline = {
    timeline: {
      id: TIMELINE,
      projectId: PROJECT,
      composition: {
        width: 1,
        height: 1,
        durationUs: "1",
        frameRate: { numerator: "1", denominator: "1" },
      },
      tracks: [],
      captionsV1: [],
    },
    stateSha256: "a".repeat(64),
  };
  const render = { jobId: MEDIA, status: "Queued", attempt: 0, updatedAt: "1" };
  const projects: ProjectApi = {
    listProjects: ok("listProjects", []),
    createProject: ok("createProject", {}),
    renameProject: ok("renameProject", {}),
    deleteProject: ok("deleteProject", undefined),
    beginUpload: ok("beginUpload", {}),
    completeUpload: ok("completeUpload", {}),
    getMediaDetails: ok("getMediaDetails", {}),
  };
  const media: MediaLibraryApi = {
    listMedia: ok("listMedia", []),
    getMediaPreview: ok("getMediaPreview", {}),
  };
  const editor: EditorApi = {
    create: ok("editor.create", timeline),
    read: ok("editor.read", timeline),
    edit: ok("editor.edit", timeline),
    render: ok("editor.render", render),
    job: ok("editor.job", render),
    cancel: ok("editor.cancel", render),
    download: ok("editor.download", { previewUrl: "p", downloadUrl: "d", expiresInSeconds: 60 }),
  };
  const jobs: JobStatusApi = {
    snapshot: async () => {
      calls.push("jobs.snapshot");
      return null;
    },
    retry: async () => {
      calls.push("jobs.retry");
      throw new Error("not used");
    },
  };
  const jobEvents: JobEventStream = {
    subscribe: () => {
      calls.push("jobEvents.subscribe");
      return () => undefined;
    },
  };
  const transports: LiveTransports = {
    projects,
    media,
    editor,
    jobs,
    jobEvents,
    loadAnalysis: async () => {
      calls.push("loadAnalysis");
      return { ok: false, status: 404, message: "Analysis is not available." };
    },
  };
  return { calls, transports };
}

test("live capabilities without a backend return typed unavailable, never fixtures", async () => {
  const { calls, transports } = recordingTransports();
  const live = createLiveWorkspace(transports);
  assert.equal(live.mode.kind, "live");
  assert.equal(live.mode.provenance.simulated, false);

  const start = await live.agent.startFromPrompt(PROJECT, {
    prompt: "Make a 45-second Reel",
    timelineId: TIMELINE,
    stateSha256: "a".repeat(64),
  });
  assert.equal(start.kind, "unavailable");
  assert.equal(start.kind === "unavailable" && start.reason, "PLANNER_NOT_CONFIGURED");
  assert.deepEqual(live.agent.availability.startFromPrompt, {
    available: false,
    reason: "PLANNER_NOT_CONFIGURED",
    message: (start as { message: string }).message,
    parameters: {},
  });

  const expectations: [
    Promise<{ kind: string; reason?: string; message?: string; parameters?: unknown }>,
    string,
  ][] = [
    [live.agent.readRun(PROJECT, MEDIA), "NO_WEB_ROUTE"],
    [live.agent.cancelRun(PROJECT, MEDIA), "NO_WEB_ROUTE"],
    [live.history.listRuns(PROJECT), "NO_BACKEND_API"],
    [live.history.listRenders(PROJECT), "NO_BACKEND_API"],
    [live.assets.list(PROJECT, "font"), "NO_BACKEND_API"],
    [live.projectSettings.read(PROJECT), "NO_BACKEND_API"],
    [live.projectSettings.update(PROJECT, { targetPlatform: "reels" }), "NO_BACKEND_API"],
    [live.analysis.requestRetry(PROJECT, MEDIA), "NO_WEB_ROUTE"],
    [live.exports.validateOutput(PROJECT, MEDIA), "NO_WEB_ROUTE"],
    // QA-UII1-6: live approval, timeline undo/redo and the sample archive have no backend.
    [live.agent.approveRun(PROJECT, MEDIA), "PLANNER_NOT_CONFIGURED"],
    [live.history.undoTimeline(PROJECT, TIMELINE, "a".repeat(64)), "NO_BACKEND_API"],
    [live.history.redoTimeline(PROJECT, TIMELINE, "a".repeat(64)), "NO_BACKEND_API"],
    [live.history.listPromptSummaries!(PROJECT), "DEMO_ONLY"],
    [live.history.undoRunChange!(PROJECT, MEDIA, "change"), "DEMO_ONLY"],
    [live.history.revertRun!(PROJECT, MEDIA), "DEMO_ONLY"],
    [
      live.captions.proposeCorrection(PROJECT, TIMELINE, {
        trackId: TIMELINE,
        startUs: "0",
        endUs: "1",
        replacementText: "x",
      }),
      "DEMO_ONLY",
    ],
  ];
  const fixtureText = JSON.stringify(DEMO_FIXTURES);
  for (const [pending, reason] of expectations) {
    const outcome = await pending;
    assert.equal(outcome.kind, "unavailable");
    assert.equal(outcome.reason, reason);
    assert.equal(outcome.message, reason);
    assert.deepEqual(outcome.parameters, {});
    assert.equal(fixtureText.includes(JSON.stringify(outcome)), false);
  }
  assert.deepEqual(calls, [], "unavailable capabilities make no request");
});

test("live ports with a backend delegate to the existing transports", async () => {
  const { calls, transports } = recordingTransports();
  const live = createLiveWorkspace(transports);
  const tracks = await live.captions.readTracks(PROJECT, TIMELINE);
  assert.deepEqual(tracks, { kind: "success", data: [] });
  const job = await live.exports.startRender(PROJECT, {
    timelineId: TIMELINE,
    stateSha256: "a".repeat(64),
    requestId: "r",
  });
  assert.equal(job.kind, "success");
  const result = await live.exports.readResult(PROJECT, MEDIA);
  assert.deepEqual(result, {
    kind: "success",
    data: { kind: "signed-output", previewUrl: "p", downloadUrl: "d", expiresInSeconds: 60 },
  });
  const analysis = await live.analysis.readOverview(PROJECT, MEDIA);
  assert.equal(analysis.kind, "not-found");
  // User text that happens to start with demo_ is not an identifier and passes through.
  await live.projects.createProject("demo_ launch reel");
  await live.projects.renameProject(PROJECT, "demo_cut");
  await live.projects.beginUpload(PROJECT, {
    filename: "demo_clip.mp4",
    mimeType: "video/mp4",
    byteSize: 1,
    sha256: "ab".repeat(32),
  });
  assert.deepEqual(calls, [
    "editor.read",
    "editor.render",
    "editor.download",
    "loadAnalysis",
    "createProject",
    "renameProject",
    "beginUpload",
  ]);
});

test("demo identifiers are refused by every live port without a request", async () => {
  const { calls, transports } = recordingTransports();
  const live = createLiveWorkspace(transports);
  const demoProject = "demo_project_podcast_en";
  const demoTimeline = "demo_timeline_podcast_en";
  const refused = { ok: false, status: 404, message: "DEMO_ID_REFUSAL" };
  assert.equal(localizeWorkspaceMessage(refused.message, "en"), "This item is not available.");

  assert.deepEqual(await live.projects.renameProject(demoProject, "x"), refused);
  assert.deepEqual(await live.projects.deleteProject(demoProject), refused);
  assert.deepEqual(await live.projects.getMediaDetails(PROJECT, "demo_media_x_1"), refused);
  assert.deepEqual(
    await live.projects.beginUpload(demoProject, {
      filename: "a.mp4",
      mimeType: "video/mp4",
      byteSize: 1,
      sha256: "ab".repeat(32),
    }),
    refused,
  );
  assert.deepEqual(await live.media.listMedia(demoProject), refused);
  assert.deepEqual(await live.media.getMediaPreview(PROJECT, "DEMO_media_1"), refused);
  assert.deepEqual(await live.editor.create(PROJECT, "demo_media_x_1", signal()), refused);
  assert.deepEqual(await live.editor.read(demoProject, demoTimeline, signal()), refused);
  assert.deepEqual(
    await live.editor.edit(PROJECT, TIMELINE, "trim", { clipId: "demo_clip_1" }, signal()),
    refused,
  );
  assert.deepEqual(
    await live.editor.render(demoProject, demoTimeline, "h", "r", signal()),
    refused,
  );
  assert.deepEqual(await live.editor.download(PROJECT, "demo_job_1", signal()), refused);
  await assert.rejects(live.jobs.snapshot(demoProject, "demo_media_x_1", signal()));
  await assert.rejects(live.jobs.retry(demoProject, "demo_media_x_1", signal()));
  const unsubscribe = live.jobEvents.subscribe(demoProject, {
    event: () => undefined,
    reconcile: () => undefined,
  });
  unsubscribe();
  for (const outcome of [
    await live.analysis.readOverview(demoProject, "demo_media_x_1"),
    await live.captions.readTracks(demoProject, demoTimeline),
    await live.exports.startRender(PROJECT, {
      timelineId: demoTimeline,
      stateSha256: "h",
      requestId: "r",
    }),
    await live.exports.readRender(demoProject, "demo_job_1"),
    await live.exports.cancelRender(demoProject, "demo_job_1"),
    await live.exports.readResult(demoProject, "demo_job_1"),
  ])
    assert.equal(outcome.kind, "not-found");
  assert.deepEqual(calls, [], "no demo identifier reached a transport");
});

test("live analysis validates the real document and maps it without float seconds", async () => {
  const { transports } = recordingTransports();
  const document = analysisFixture("1.2.0");
  const live = createLiveWorkspace({
    ...transports,
    loadAnalysis: async () => ({ ok: true, data: document }),
  });
  const overview = await live.analysis.readOverview(ANALYSIS_PROJECT, ANALYSIS_MEDIA);
  assert.equal(overview.kind, "success");
  if (overview.kind !== "success") return;
  assert.equal(overview.data.mediaAssetId, ANALYSIS_MEDIA);
  assert.equal(overview.data.sourceSha256, document.source.sha256);
  assert.equal(overview.data.provenance.kind, "live-service");
  const transcript = overview.data.transcript;
  assert.equal(transcript.status, "completed");
  if (transcript.status !== "completed") return;
  assert.equal(transcript.language, "ar");
  assert.deepEqual(transcript.segments, [
    { id: "segment-1", startUs: "0", endUs: "1000000", text: "Hello مرحبا" },
  ]);
  // A document for another media asset or an invalid document is an error, not data.
  const mismatched = createLiveWorkspace({
    ...transports,
    loadAnalysis: async () => ({ ok: true, data: document }),
  });
  assert.equal((await mismatched.analysis.readOverview(ANALYSIS_PROJECT, MEDIA)).kind, "error");
  const invalid = createLiveWorkspace({
    ...transports,
    loadAnalysis: async () => ({ ok: true, data: { schemaVersion: "9" } }),
  });
  assert.deepEqual(await invalid.analysis.readOverview(ANALYSIS_PROJECT, ANALYSIS_MEDIA), {
    kind: "error",
    message: "ANALYSIS_NOT_AVAILABLE",
    retryable: true,
  });
});
