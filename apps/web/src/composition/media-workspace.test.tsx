import "../presentation/dom-setup";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import type { DerivationJob, InspectionJob, JobEventStream } from "../job-contract";
import { LIVE_WORKSPACE_MODE } from "../contracts/workspace-mode";
import { MediaDetail } from "../presentation/media/media-detail-page";
import { JOB_SILENCE_MS, MAX_JOB_SILENCE_MS } from "../presentation/media/silence";
import { LiveWorkspaceClient } from "./workspace-client";
import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDemoWorkspace } from "../infrastructure/demo/workspace";
import { mediaCopyFor } from "../presentation/media/copy";
import { readinessLabels } from "../presentation/media/readiness";
import { MediaLibrary } from "../presentation/media-library";
import { validateMediaFile, MAX_MEDIA_BYTES } from "../presentation/upload-policy";
import { RunPanel } from "../presentation/runs/run-pages";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { waveformColumns } from "../presentation/media/waveform";
import { demoScenarioSummaries } from "../infrastructure/demo/scenarios";
import { DemoProject } from "../presentation/workspace/demo-workspace";
import { ProjectScreen } from "../presentation/project-screen";
import { browserProjectApi } from "../presentation/browser-project-api";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { clearDemoStorage, resetDemoWorkspace } from "../presentation/global/workspace-access";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const PROJECT = "demo_project_mixed_language";
const SOURCE = "demo_media_mixed_language_1";
const demo = (storage = window.localStorage, mediaIndexedDB = new IDBFactory()) =>
  createDemoWorkspace("mixed-language", {
    stepMs: 0,
    storage,
    mediaIndexedDB,
  })!;

for (const { language, empty, browse, add, confirm, added, alreadyPresent } of [
  {
    language: "en",
    empty: "No sample media in this project.",
    browse: "Browse scenario sample videos",
    add: "Add sample video",
    confirm: "Add sample source",
    added: "Sample source added.",
    alreadyPresent: "The sample is already in the library.",
  },
  {
    language: "ar",
    empty: "لا توجد وسائط نموذجية في هذا المشروع.",
    browse: "تصفّح الفيديوهات النموذجية للسيناريو",
    add: "إضافة فيديو تجريبي",
    confirm: "إضافة المصدر التجريبي",
    added: "تمت إضافة المصدر التجريبي.",
    alreadyPresent: "الفيديو التجريبي موجود بالفعل في المكتبة.",
  },
] as const) {
  test(`a new demo project's empty media can show and add scenario samples in ${language}`, async () => {
    const workspace = demo();
    try {
      assert.ok((await workspace.projects.deleteProject(PROJECT)).ok);
      const created = await workspace.projects.createProject("New demo project");
      assert.ok(created.ok);
      render(
        <PreferencesProvider language={language}>
          <WorkspaceProvider capabilities={workspace}>
            <DemoProject
              projectId={created.data.id}
              scenario={demoScenarioSummaries().find((scenario) => scenario.projectId === PROJECT)!}
            />
          </WorkspaceProvider>
        </PreferencesProvider>,
      );
      await screen.findByText(empty);
      assert.equal(screen.queryByText("sample-bilingual-talk.mp4"), null);
      const details = screen.getByText(browse).closest("details");
      assert.ok(details);
      details.open = true;
      fireEvent(details, new Event("toggle"));
      await screen.findByText("sample-bilingual-talk.mp4");
      fireEvent.click(screen.getByRole("button", { name: add }));
      fireEvent.click(await screen.findByRole("button", { name: confirm }));
      await screen.findByText("sample-close-up.mp4");
      assert.ok(screen.getByText(added));
      fireEvent.click(screen.getByRole("button", { name: confirm }));
      await screen.findByText(alreadyPresent);
      assert.equal(screen.queryByText(added), null);
      assert.equal(screen.getAllByText("sample-close-up.mp4").length, 1);
      assert.ok(screen.getByText(empty));
      assert.equal(document.querySelector('input[type="file"]'), null);
    } finally {
      workspace.dispose();
    }
  });
}

test("the dedicated library supports keyboard view changes, search and authored stage filters", async () => {
  const workspace = demo();
  try {
    render(
      <MediaLibrary
        projectId={PROJECT}
        api={workspace.media}
        stream={workspace.jobEvents}
        dedicated
        demo
      />,
    );
    await screen.findByText("sample-bilingual-talk.mp4");
    const grid = screen.getByRole("radio", { name: "Grid" });
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    assert.equal(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked"), "true");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "transcribing" } });
    assert.ok(screen.getByText("sample-market-ambience.webm"));
    assert.equal(screen.queryByText("sample-bilingual-talk.mp4"), null);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search media" }), {
      target: { value: "missing" },
    });
    assert.ok(screen.getByText("No matching media"));
  } finally {
    workspace.dispose();
  }
});

test("demo run history renders authored items and exposes independent per-change undo", async () => {
  const workspace = demo();
  try {
    const app = (runId?: string) => (
      <WorkspaceProvider capabilities={workspace}>
        <DemoProject
          projectId={PROJECT}
          scenario={demoScenarioSummaries().find((scenario) => scenario.projectId === PROJECT)!}
          initialTab="runs"
          {...(runId ? { runId } : {})}
        />
      </WorkspaceProvider>
    );
    const view = render(app());
    const link = await screen.findByRole("link", { name: "45-second Reel edit" });
    assert.equal(screen.getByRole("tab", { name: "Runs" }).getAttribute("aria-selected"), "true");
    const runId = link.getAttribute("href")!.split("/").at(-1)!;
    assert.match(runId, /^demo_run_/);
    assert.equal(screen.queryByText(runId, { exact: false }), null);
    view.rerender(app(runId));
    await screen.findByRole("heading", { name: "Applied changes" });
    assert.equal(screen.queryByText(runId, { exact: false }), null);
    fireEvent.click(screen.getByRole("button", { name: "Undo \u2068Opening clip\u2069" }));
    await screen.findByText("Opening pause included");
    assert.ok(screen.getByRole("button", { name: "Undo \u2068Timeline length\u2069" }));
    const reverted = await workspace.history.revertRun!(PROJECT, runId);
    assert.equal(reverted.kind, "success");
    if (reverted.kind === "success") assert.equal(reverted.data.appliedChanges.length, 0);
    assert.equal(
      (await workspace.history.revertRun!("demo_project_podcast_en", runId)).kind,
      "not-found",
    );
    const prompts = await workspace.history.listPromptSummaries!(PROJECT);
    assert.ok(prompts.kind === "success" && prompts.data.length === 3);
  } finally {
    workspace.dispose();
  }
});

test("demo media removal is scenario-scoped and removes details and analysis", async () => {
  const storage = window.localStorage;
  const factory = new IDBFactory();
  const first = demo(storage, factory);
  try {
    assert.equal(
      (await first.demoMedia!.removeSample("demo_project_podcast_en", SOURCE)).kind,
      "not-found",
    );
    assert.equal((await first.demoMedia!.removeSample(PROJECT, SOURCE)).kind, "success");
    assert.equal((await first.projects.getMediaDetails(PROJECT, SOURCE)).ok, false);
    assert.equal((await first.analysis.readOverview(PROJECT, SOURCE)).kind, "not-found");
    const resumed = demo(storage, factory);
    try {
      const library = await resumed.media.listMedia(PROJECT);
      assert.ok(library.ok && !library.data.some((item) => item.id === SOURCE));
      assert.equal((await resumed.demoMedia!.addSample(PROJECT)).kind, "success");
    } finally {
      resumed.dispose();
    }
  } finally {
    first.dispose();
    storage.clear();
  }
});

test("upload limits and waveform use supported inputs and source positions", () => {
  for (const extension of ["mp4", "mov", "mkv", "webm"]) {
    const file = new File(["video"], `sample.${extension}`);
    assert.ok("mimeType" in validateMediaFile(file));
  }
  assert.ok("error" in validateMediaFile(new File(["video"], "sample.avi")));
  assert.ok("error" in validateMediaFile(new File([], "sample.mp4")));
  const oversized = new File(["video"], "sample.mp4");
  Object.defineProperty(oversized, "size", { value: MAX_MEDIA_BYTES + 1 });
  assert.ok("error" in validateMediaFile(oversized));
  assert.deepEqual(
    waveformColumns(
      [
        { atUs: "500000", minimum: -0.3, maximum: 0.5 },
        { atUs: "500500", minimum: -0.5, maximum: 0.3 },
        { atUs: "1000000", minimum: 0, maximum: 0 },
      ],
      "1000000",
    ),
    [
      [240, { minimum: -0.5, maximum: 0.5 }],
      [479, { minimum: 0, maximum: 0 }],
    ],
  );
});

test("run titles in the Runs tab cannot be bidi-spoofed and blank titles get a name", async () => {
  const workspace = demo();
  const listRuns = workspace.history.listRuns.bind(workspace.history);
  const spoofed = {
    ...workspace,
    history: {
      ...workspace.history,
      async listRuns(...args: Parameters<typeof listRuns>) {
        const result = await listRuns(...args);
        if (result.kind !== "success") return result;
        const [first, second, ...rest] = result.data.runs;
        return {
          ...result,
          data: {
            ...result.data,
            runs: [
              { ...first!, summary: "Reel\u2069\u202Egnp.exe" },
              { ...second!, summary: "\u200B\u2060" },
              ...rest,
            ],
          },
        };
      },
    },
  };
  try {
    render(
      <WorkspaceProvider capabilities={spoofed}>
        <DemoProject
          projectId={PROJECT}
          scenario={demoScenarioSummaries().find((scenario) => scenario.projectId === PROJECT)!}
          initialTab="runs"
        />
      </WorkspaceProvider>,
    );
    const link = await screen.findByRole("link", { name: "Reelgnp.exe" });
    assert.equal(link.querySelector("bdi")?.getAttribute("dir"), "auto");
    assert.ok(screen.getByRole("link", { name: "Untitled run" }));
  } finally {
    workspace.dispose();
  }
});

test("live runs list the project's real runs and say that no planner is configured", async () => {
  const liveProject = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
  const fetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === "/auth/me") return Response.json({ id: liveProject, email: "reader@example.test" });
    if (url === "/api/projects")
      return Response.json({
        ok: true,
        data: [
          { id: liveProject, name: "Live project", role: "viewer", createdAt: "0", updatedAt: "0" },
        ],
      });
    if (url === `/api/projects/${liveProject}/agent-runs`)
      return Response.json({
        ok: true,
        data: { schemaVersion: "1.0.0", runs: [], hasMore: false },
      });
    throw new Error("Unexpected request");
  };
  try {
    render(
      <LiveWorkspaceClient>
        <ProjectScreen
          projectId={liveProject}
          api={browserProjectApi}
          initialTab="runs"
          runs={<RunPanel projectId={liveProject} />}
        />
      </LiveWorkspaceClient>,
    );
    await screen.findByText("No runs yet");
    assert.ok(screen.getByText("The AI planner is not configured"));
    assert.equal(screen.queryByText("PLANNER_NOT_CONFIGURED"), null);
    assert.equal(screen.queryByText("45-second Reel edit"), null);
    assert.equal(screen.queryByRole("link", { name: "Prompt history" }), null);
    assert.equal(screen.getByRole("tab", { name: "Runs" }).getAttribute("aria-selected"), "true");
    assert.deepEqual(requests.sort(), ["/api/projects", `/api/projects/${liveProject}/agent-runs`]);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("source details distinguish a rejection from an inspection failure and clear the old reason after retry", async () => {
  const sample = demo();
  const record = await sample.projects.getMediaDetails(PROJECT, SOURCE);
  const projects = await sample.projects.listProjects();
  assert.ok(record.ok && projects.ok);
  const project = projects.data[0]!;
  const original = record.data;
  const job: InspectionJob = {
    jobId: "old",
    jobType: "media.inspect",
    status: "Failed",
    attempt: 1,
    reason: "processing_failed",
    createdAt: "1",
    updatedAt: "1",
    sequence: 1,
  };
  try {
    for (const rejected of [true, false]) {
      const source = rejected
        ? {
            ...original,
            validationStatus: "rejected" as const,
            rejectionMessage: "The file is not recognized.",
          }
        : {
            ...original,
            inspectionStatus: "failed" as const,
            validationStatus: "pending" as const,
            inspectionError: "The video stream could not be read.",
          };
      const workspace = {
        ...sample,
        mode: LIVE_WORKSPACE_MODE,
        projects: {
          ...sample.projects,
          getMediaDetails: async () => ({ ok: true as const, data: source }),
        },
        jobs: {
          ...sample.jobs,
          snapshot: async () => job,
          retry: async (): Promise<InspectionJob> => ({
            ...job,
            jobId: "new",
            status: "Queued",
            createdAt: "2",
            reason: null,
          }),
        },
      };
      const view = render(
        <WorkspaceProvider capabilities={workspace}>
          <MediaDetail project={project} mediaId={SOURCE} base="/projects/sample" />
        </WorkspaceProvider>,
      );
      if (rejected) {
        await screen.findByText("Source rejected");
        assert.equal(screen.getByText("The file is not recognized.").tagName, "BDI");
        assert.equal(screen.queryByText("Inspection failed"), null);
      } else {
        await screen.findByText("The video stream could not be read.");
        assert.ok(screen.getByText("Inspection failed"));
        const retry = await screen.findByRole("button", { name: "Retry inspection" });
        retry.focus();
        fireEvent.click(retry);
        await screen.findByText("Queued");
        assert.equal(document.activeElement?.textContent, "Queued");
        assert.equal(screen.queryByText("The video stream could not be read."), null);
      }
      view.unmount();
    }
  } finally {
    sample.dispose();
  }
});

for (const language of ["en", "ar"] as const)
  for (const role of ["owner", "editor", "viewer"] as const)
    test(`source details explain a dead preview job to the ${role} (${language})`, async () => {
      const text = mediaCopyFor(language);
      const sample = demo();
      const record = await sample.projects.getMediaDetails(PROJECT, SOURCE);
      const library = await sample.media.listMedia(PROJECT);
      const projects = await sample.projects.listProjects();
      assert.ok(record.ok && library.ok && projects.ok);
      const source = {
        ...record.data,
        inspectionStatus: "completed" as const,
        validationStatus: "validated" as const,
      };
      const items = library.data
        .filter((item) => item.id === SOURCE)
        .map(({ demoStage: _stage, ...item }) => ({
          ...item,
          kind: "video" as const,
          inspectionStatus: "completed" as const,
          validationStatus: "validated" as const,
          previews: { proxy: false, poster: false, sprite: false },
        }));
      assert.equal(items.length, 1);
      const job: DerivationJob = {
        jobId: "old",
        jobType: "media.derive",
        status: "Failed",
        attempt: 3,
        reason: "processing_failed",
        createdAt: "1",
        updatedAt: "1",
        sequence: 6,
      };
      const workspace = {
        ...sample,
        mode: LIVE_WORKSPACE_MODE,
        projects: {
          ...sample.projects,
          getMediaDetails: async () => ({ ok: true as const, data: source }),
        },
        media: { ...sample.media, listMedia: async () => ({ ok: true as const, data: items }) },
        jobs: {
          ...sample.jobs,
          derivation: async () => job,
          retryDerivation: async (): Promise<DerivationJob> => ({
            ...job,
            jobId: "new",
            status: "Queued",
            createdAt: "2",
            reason: null,
          }),
        },
      };
      const view = render(
        <PreferencesProvider language={language}>
          <WorkspaceProvider capabilities={workspace}>
            <MediaDetail
              project={{ ...projects.data[0]!, role }}
              mediaId={SOURCE}
              base="/projects/sample"
            />
          </WorkspaceProvider>
        </PreferencesProvider>,
      );
      try {
        await screen.findByText(text("Preview preparation failed"));
        assert.ok(screen.getByText(readinessLabels.failed[language === "ar" ? 1 : 0]));
        assert.equal(screen.queryByText(text("Inspection failed")), null);
        const ask = new RegExp(
          text("Ask the project owner or an editor to retry the preparation."),
        );
        const retry = screen.queryByRole("button", { name: text("Retry preparation") });
        if (role === "viewer") {
          assert.equal(retry, null);
          assert.ok(screen.getByText(ask));
          return;
        }
        assert.ok(retry);
        assert.equal(screen.queryByText(ask), null);
        retry.focus();
        fireEvent.click(retry);
        const processing = readinessLabels.processing[language === "ar" ? 1 : 0];
        await screen.findByText(processing);
        assert.equal(document.activeElement?.textContent, processing);
        assert.equal(screen.queryByText(text("Preview preparation failed")), null);
      } finally {
        view.unmount();
        sample.dispose();
      }
    });

type InspectionRow = {
  inspectionStatus: "pending" | "failed" | "completed";
  validationStatus: "pending" | "validated";
};
const COMPLETED_ROW: InspectionRow = {
  inspectionStatus: "completed",
  validationStatus: "validated",
};
/** The source page over mutable durable state, with a controllable clock and Job stream. */
async function liveDetail(
  t: TestContext,
  initial: { row?: InspectionRow; job?: Partial<InspectionJob> } = {},
) {
  const sample = demo();
  const record = await sample.projects.getMediaDetails(PROJECT, SOURCE);
  const projects = await sample.projects.listProjects();
  const library = await sample.media.listMedia(PROJECT);
  assert.ok(record.ok && projects.ok && library.ok);
  const listed = library.data.find((item) => item.id === SOURCE)!;
  const listeners = new Set<Parameters<JobEventStream["subscribe"]>[1]>();
  const job: InspectionJob = {
    jobId: "job",
    jobType: "media.inspect",
    status: "Running",
    attempt: 1,
    reason: null,
    createdAt: "1",
    updatedAt: "1",
    sequence: 1,
    ...initial.job,
  };
  const live = {
    row: initial.row ?? { inspectionStatus: "pending", validationStatus: "pending" },
    job,
    ready: false,
    offline: false,
    unavailable: false,
    held: undefined as Promise<void> | undefined,
    snapshot: undefined as (() => Promise<InspectionJob>) | undefined,
    reads: 0,
    jobReads: 0,
  };
  const workspace = {
    ...sample,
    mode: LIVE_WORKSPACE_MODE,
    jobEvents: {
      subscribe(_project: string, listener: Parameters<JobEventStream["subscribe"]>[1]) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    projects: {
      ...sample.projects,
      getMediaDetails: async () => {
        live.reads++;
        await live.held;
        if (live.offline) throw new Error("offline");
        if (live.unavailable) return { ok: false as const, status: 503, message: "Unavailable" };
        return { ok: true as const, data: { ...record.data, ...live.row } };
      },
    },
    media: {
      ...sample.media,
      listMedia: async () => ({
        ok: true as const,
        data: [
          {
            ...listed,
            ...live.row,
            previews: { proxy: live.ready, poster: live.ready, sprite: live.ready },
          },
        ],
      }),
    },
    jobs: {
      ...sample.jobs,
      snapshot: async () => {
        live.jobReads++;
        return live.snapshot?.() ?? live.job;
      },
      retry: async () => live.job,
    },
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = render(
    <WorkspaceProvider capabilities={workspace}>
      <MediaDetail project={projects.data[0]!} mediaId={SOURCE} base="/projects/sample" />
    </WorkspaceProvider>,
  );
  return Object.assign(live, {
    view,
    async advance(ms: number) {
      await act(async () => t.mock.timers.tick(ms));
      await act(async () => {
        for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
      });
    },
    interrupt: () => act(() => listeners.forEach((listener) => listener.interrupted?.())),
    reopen: () => act(() => listeners.forEach((listener) => listener.reconcile())),
    unmount() {
      view.unmount();
      sample.dispose();
    },
  });
}

test("source details recover a lost terminal event quietly and keep the page after a missed read", async (t) => {
  const live = await liveDetail(t);
  try {
    await live.advance(0);
    assert.ok(screen.getByText("Probing"));
    let mutations = 0;
    const observer = new MutationObserver((records) => (mutations += records.length));
    observer.observe(live.view.container, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    live.offline = true;
    await live.advance(JOB_SILENCE_MS);
    live.offline = false;
    let release: (() => void) | undefined;
    live.held = new Promise((resolve) => (release = resolve));
    await live.advance(JOB_SILENCE_MS * 2);
    assert.equal(live.reads, 3);
    release!();
    live.held = undefined;
    await live.advance(0);
    assert.equal(mutations, 0, "missed and unchanged reads give a live region nothing to say");
    observer.disconnect();

    live.interrupt();
    await live.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(live.reads, 3, "nothing is read while the stream is interrupted");
    live.reopen();
    await live.advance(JOB_SILENCE_MS - 1);
    assert.equal(live.reads, 4, "the reconnect reads once");

    live.job = { ...live.job, status: "Completed" };
    live.row = COMPLETED_ROW;
    await live.advance(JOB_SILENCE_MS * 4);
    assert.ok(screen.getByText("Processing"));
    await live.advance(0); // The sample analysis answers on a timer.
    live.ready = true;
    await live.advance(MAX_JOB_SILENCE_MS);
    assert.ok(screen.getByText("Ready"));
    const settled = live.reads;
    await live.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(live.reads, settled);
  } finally {
    live.unmount();
  }
});

test("source details recover a retry whose row read fails once after a lost terminal event", async (t) => {
  const live = await liveDetail(t, {
    row: { inspectionStatus: "failed", validationStatus: "pending" },
    job: { status: "Failed", reason: "processing_failed" },
  });
  try {
    await live.advance(0);
    live.job = { ...live.job, jobId: "job-2", status: "Queued", createdAt: "2", updatedAt: "2" };
    fireEvent.click(screen.getByRole("button", { name: "Retry inspection" }));
    await live.advance(0);
    assert.ok(screen.getByText("Queued"));

    live.job = { ...live.job, status: "Completed" };
    live.row = COMPLETED_ROW;
    live.ready = true;
    live.unavailable = true;
    const { reads } = live;
    await live.advance(JOB_SILENCE_MS);
    assert.equal(live.reads, reads + 1);
    assert.ok(screen.getByText("Processing"), "a missed read keeps the page");
    live.unavailable = false;
    await live.advance(JOB_SILENCE_MS);
    assert.ok(screen.getByText("Ready"));
    await live.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(live.reads, reads + 2, "an answered row is not read again");
  } finally {
    live.unmount();
  }
});

test("source details read an ended Job once for the latest of two reconnects", async (t) => {
  const live = await liveDetail(t, {
    row: { inspectionStatus: "failed", validationStatus: "pending" },
    job: { status: "Failed", reason: "processing_failed" },
  });
  try {
    await live.advance(0);
    const answers: (() => void)[] = [];
    live.snapshot = () => {
      const { job } = live;
      return new Promise((resolve) => answers.push(() => resolve(job)));
    };
    live.interrupt();
    live.reopen();
    await live.advance(300);
    assert.equal(live.jobReads, 2);
    // Two more opens while that read is under way, the second during its follow-up.
    live.interrupt();
    live.reopen();
    await live.advance(300);
    answers.shift()!();
    await live.advance(0);
    assert.equal(live.jobReads, 3);
    live.interrupt();
    live.job = { ...live.job, jobId: "job-2", status: "Running", createdAt: "2", updatedAt: "2" };
    live.reopen();
    await live.advance(300);
    answers.shift()!();
    await live.advance(0);
    assert.equal(live.jobReads, 4);
    answers.shift()!();
    await live.advance(0);
    assert.ok(screen.getByText("Probing"));
    assert.equal(live.jobReads, 4);
  } finally {
    live.unmount();
  }
});

test("the sample removal dialog describes the source using an isolated filename", async () => {
  const sample = demo();
  try {
    const projects = await sample.projects.listProjects();
    assert.ok(projects.ok);
    render(
      <WorkspaceProvider capabilities={sample}>
        <MediaDetail project={projects.data[0]!} mediaId={SOURCE} base="/demo/projects/sample" />
      </WorkspaceProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove source" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove sample source?" });
    const descriptionId = dialog.getAttribute("aria-describedby");
    assert.ok(descriptionId);
    const description = document.getElementById(descriptionId);
    assert.equal(description?.querySelector("bdi")?.textContent, "sample-bilingual-talk.mp4");
    assert.match(description?.textContent ?? "", /from this demo media library/);
  } finally {
    sample.dispose();
  }
});

for (const focusRemovedControl of [true, false]) {
  test(`a source removal from outside the detail recovers focus only if needed, removed=${focusRemovedControl}`, async (t) => {
    const observer = demo();
    t.after(() => observer.dispose());
    const projects = await observer.projects.listProjects();
    assert.ok(projects.ok);
    render(
      <WorkspaceProvider capabilities={observer}>
        <button>Workspace control</button>
        <MediaDetail project={projects.data[0]!} mediaId={SOURCE} base="/demo/projects/sample" />
      </WorkspaceProvider>,
    );
    const remove = await screen.findByRole("button", { name: "Remove source" });
    const stable = screen.getByRole("button", { name: "Workspace control" });
    const before = focusRemovedControl ? remove : stable;
    before.focus();
    assert.ok(document.activeElement === before, "the starting control should have focus");

    await act(async () => {
      assert.equal((await observer.demoMedia!.removeSample(PROJECT, SOURCE)).kind, "success");
    });
    await screen.findByRole("heading", { name: "This source is no longer in the library" });
    const recovery = screen.getByRole("link", { name: "Back to media library" });
    assert.ok(
      document.activeElement === (focusRemovedControl ? recovery : stable),
      "focus should remain on a usable control",
    );
    const notices = screen.getAllByRole("status");
    assert.deepEqual(
      notices.map((notice) => notice.textContent),
      [""],
    );
  });
}

test("a refresh received during removal reconciles the detail and retains the failure until dismissal", async (t) => {
  const factory = new IDBFactory();
  const indexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  const a = demo(window.localStorage, factory);
  const b = createDemoWorkspace("mixed-language", { stepMs: 0, storage: window.localStorage })!;
  t.after(() => {
    a.dispose();
    b.dispose();
    if (indexedDB) Object.defineProperty(globalThis, "indexedDB", indexedDB);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });
  const projects = await b.projects.listProjects();
  assert.ok(projects.ok);
  let settleRemoval!: () => void;
  const pending = new Promise<void>((resolve) => (settleRemoval = resolve));
  const refreshed = new Promise<void>((resolve) => b.demoMedia!.subscribe(resolve));
  const capabilities = {
    ...b,
    demoMedia: {
      ...b.demoMedia!,
      async removeSample(...args: Parameters<NonNullable<typeof b.demoMedia>["removeSample"]>) {
        await pending;
        return a.demoMedia!.removeSample(...args);
      },
    },
  };
  render(
    <WorkspaceProvider capabilities={capabilities}>
      <MediaDetail project={projects.data[0]!} mediaId={SOURCE} base="/demo/projects/sample" />
    </WorkspaceProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Remove source" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove sample source" }));
  assert.equal(document.activeElement?.textContent, "Close");
  await act(async () => {
    assert.equal((await a.demoMedia!.removeSample(PROJECT, SOURCE)).kind, "success");
    window.dispatchEvent(new Event("focus"));
    await refreshed;
    assert.equal(within(dialog).queryByRole("alert"), null);
    settleRemoval();
  });
  const failure = await within(dialog).findByRole("alert");
  assert.equal(failure.textContent, "The sample source could not be removed.");
  assert.equal(screen.getAllByRole("alert").length, 1);
  assert.equal(
    within(dialog)
      .getByRole("button", { name: "Remove sample source" })
      .getAttribute("aria-disabled"),
    "true",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await screen.findByText("This source is no longer in the library");
  assert.equal(screen.queryByRole("alert"), null);
  assert.equal(screen.queryByRole("button", { name: "Remove source" }), null);
  const back = screen.getByRole("link", { name: "Back to media library" });
  await waitFor(() => assert.equal(document.activeElement, back));
});

test("reset failure preserves saved state and cleanup denial cannot resurrect committed imports", async (t) => {
  const db = new IDBFactory();
  const projectKey = "editagent-demo:mixed-language:2026-12-10.1:projects";
  const historyKey = "editagent-demo:mixed-language:2026-12-10.1:run-history";
  const runId = "demo_run_history_mixed_language_03";
  const legacyProject = {
    id: "demo_project_seed",
    name: "Legacy project",
    role: "owner",
    createdAt: "1765324800000",
    updatedAt: "1765324800000",
  };
  const legacy = JSON.stringify([legacyProject]);
  window.localStorage.setItem(projectKey, legacy);
  window.localStorage.setItem(historyKey, '["opening"]');
  const a = demo(window.localStorage, db);
  const b = demo(window.localStorage, db);
  t.after(() => {
    a.dispose();
    b.dispose();
  });
  const removedFirst = "editagent-demo:mixed-language:v1:draft";
  window.localStorage.setItem(removedFirst, "draft");
  window.localStorage.setItem("unrelated", "keep");
  const cleanup = t.mock.fn(() =>
    clearDemoStorage({
      get length() {
        return window.localStorage.length;
      },
      key: (index) => window.localStorage.key(index),
      removeItem(key) {
        if (key === projectKey || key === historyKey)
          throw new DOMException("Denied", "SecurityError");
        window.localStorage.removeItem(key);
      },
    }),
  );

  const firstAdd = await a.demoMedia!.addSample(PROJECT);
  assert.ok(firstAdd.kind === "success");
  await b.mediaReady;
  const list = async () => {
    const result = await b.projects.listProjects();
    assert.ok(result.ok);
    return result.data.map(({ id }) => id);
  };
  const undone = async () => {
    const result = await b.agent.readRun(PROJECT, runId);
    assert.equal(result.kind, "success");
    return result.data.sampleAudit?.changes.filter((change) => change.undone).map(({ id }) => id);
  };
  assert.deepEqual(await list(), [legacyProject.id]);
  assert.deepEqual(await undone(), ["opening"]);

  const put = t.mock.method(IDBObjectStore.prototype, "put", () => {
    throw new DOMException("Denied", "QuotaExceededError");
  });
  assert.equal(await resetDemoWorkspace(a.demoMedia!, cleanup), "failed");
  put.mock.restore();
  assert.equal(cleanup.mock.callCount(), 0);
  assert.equal(window.localStorage.getItem(removedFirst), "draft");
  assert.equal(window.localStorage.getItem(projectKey), legacy);
  assert.equal((await a.projects.getMediaDetails(PROJECT, firstAdd.data.id)).ok, true);
  assert.deepEqual(await list(), [legacyProject.id]);
  assert.deepEqual(await undone(), ["opening"]);

  assert.equal(await resetDemoWorkspace(a.demoMedia!, cleanup), "complete");
  assert.equal(cleanup.mock.callCount(), 1);
  assert.equal(window.localStorage.getItem(removedFirst), null);
  assert.equal(window.localStorage.getItem(projectKey), legacy);
  assert.equal(window.localStorage.getItem(historyKey), '["opening"]');
  assert.equal(window.localStorage.getItem("unrelated"), "keep");
  assert.equal((await a.projects.getMediaDetails(PROJECT, firstAdd.data.id)).ok, false);
  assert.deepEqual(await list(), [PROJECT]);
  assert.deepEqual(await undone(), []);
  assert.deepEqual(await b.demoMedia!.addSample(PROJECT), firstAdd);
  assert.deepEqual(await a.demoMedia!.addSample(PROJECT), {
    kind: "success",
    data: { id: firstAdd.data.id, status: "already-present" },
  });
  const final = await a.projects.getMediaDetails(PROJECT, firstAdd.data.id);
  assert.equal(final.ok, true);
});

test("deleting a restored sample project announces the fresh committed action", async (t) => {
  const workspace = demo();
  t.after(() => workspace.dispose());
  render(
    <WorkspaceProvider capabilities={workspace}>
      <DemoProject
        projectId={PROJECT}
        scenario={demoScenarioSummaries().find((scenario) => scenario.projectId === PROJECT)!}
        initialTab="settings"
      />
    </WorkspaceProvider>,
  );

  async function deleteFromSettings() {
    fireEvent.click(await screen.findByRole("button", { name: "Delete project" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete project" }),
    );
    await screen.findByRole("heading", { name: "Project is not available" });
    assert.equal(
      screen
        .getAllByRole("status")
        .filter((status) => status.textContent === "Sample project deleted.").length,
      1,
    );
  }

  await deleteFromSettings();
  await act(async () => {
    assert.equal((await workspace.demoMedia!.resetSelection()).kind, "success");
  });
  await screen.findByRole("textbox", { name: "Project name" });
  assert.equal(screen.queryByText("Sample project deleted."), null);
  await deleteFromSettings();
});
