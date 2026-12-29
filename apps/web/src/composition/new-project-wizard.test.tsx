import "../presentation/dom-setup";
import { IDBFactory } from "fake-indexeddb";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ANALYSIS_MEDIA, analysisFixture } from "../analysis-test-fixture";
import { RUN_ID, RUN_PROJECT, RUN_TIMELINE } from "../agent-run-test-fixture";
import type { AgentPort, AgentPromptRequest } from "../contracts/agent-port";
import { AVAILABLE, unavailable } from "../contracts/capability-outcome";
import type { DerivationJob, InspectionJob } from "../job-contract";
import { liveProject, liveTransports, readyVideo } from "../live-transports-test-fixture";
import { messagesFor } from "../presentation/i18n";
import { NewProjectWizard } from "../presentation/new-project";
import { draftKey, readDraft } from "../presentation/new-project-draft";
import { PreferencesProvider } from "../presentation/preferences-provider";
import type { SessionState } from "../presentation/session-client";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { createLiveWorkspace, type LiveTransports } from "./live-capabilities";

const USER = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e70";
const PROMPT = "Keep the strongest moments";
const en = messagesFor("en");
const copy = en.newProject;
const identity: SessionState = {
  status: "authenticated",
  user: { id: USER, email: "owner@example.test" },
};
const session = {
  subscribe: () => () => undefined,
  getSnapshot: () => identity,
  getServerSnapshot: () => identity,
};

beforeEach(() => {
  Object.defineProperty(globalThis, "indexedDB", { value: new IDBFactory(), configurable: true });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function open(
  transports: LiveTransports,
  { agent, language = "en" }: { agent?: Partial<AgentPort>; language?: "en" | "ar" } = {},
) {
  const paths: string[] = [];
  const workspace = createLiveWorkspace(transports);
  render(
    <PreferencesProvider language={language}>
      <WorkspaceProvider
        capabilities={{ ...workspace, agent: { ...workspace.agent, ...agent } as AgentPort }}
      >
        <NewProjectWizard session={session} navigate={(path) => paths.push(path)} />
      </WorkspaceProvider>
    </PreferencesProvider>,
  );
  return paths;
}
const next = () => fireEvent.click(screen.getByRole("button", { name: en.common.next }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
const step = (index: number) =>
  screen.findByRole("heading", { level: 2, name: copy.steps[index]! });

/** Fills every step up to the review. */
async function fill() {
  type(en.dashboard.nameLabel, "Launch");
  next();
  await step(1);
  fireEvent.change(screen.getByLabelText(copy.platform), { target: { value: "tiktok" } });
  fireEvent.change(screen.getByLabelText(copy.duration), { target: { value: "45" } });
  next();
  await step(2);
  type(copy.promptLabel, PROMPT);
  next();
  await step(3);
}
const created = { createProject: async () => ({ ok: true as const, data: liveProject() }) };
type Section = "completed" | "pending" | "failed";
/** An analysis document. `unmeasured` is a completed audio section that says nothing on silence. */
function analysisDocument(transcript: Section, audio: Section | "unmeasured") {
  const document = analysisFixture("1.2.0");
  const { provenance } = document.sections.transcript;
  const pending = { status: "not_available" };
  const failed = document.sections.audio;
  const completed = {
    status: "completed",
    data: {
      loudness: { integratedLufs: -20, truePeakDbtp: -3 },
      ...(audio === "completed" ? { silence: [{ startUs: "1000000", endUs: "1500000" }] } : {}),
    },
    provenance,
  };
  return {
    ...document,
    sections: {
      ...document.sections,
      transcript: { completed: document.sections.transcript, pending, failed }[transcript],
      audio: { completed, unmeasured: completed, pending, failed }[audio],
    },
  };
}
const analysed = async () => ({
  ok: true as const,
  data: analysisDocument("completed", "completed"),
});
const library = (...videos: ReturnType<typeof readyVideo>[]): Pick<LiveTransports, "media"> => ({
  media: {
    ...liveTransports().media,
    listMedia: async () => ({ ok: true, data: videos }),
  },
});

/** A configured planner: the seam a backend with prompt admission would fill. */
function planner(requests: AgentPromptRequest[]): Partial<AgentPort> {
  return {
    availability: {
      ...createLiveWorkspace(liveTransports()).agent.availability,
      startFromPrompt: AVAILABLE,
    },
    startFromPrompt: async (projectId, request) => {
      requests.push(request);
      return {
        kind: "success",
        data: {
          runId: RUN_ID,
          projectId,
          status: "queued",
          planSummary: [],
          stages: [],
          appliedChanges: [],
          stopReason: null,
          provenance: createLiveWorkspace(liveTransports()).mode.provenance,
        },
      };
    },
  };
}

test("each step validates, the platform sets the shape, and the review shows the choices", async () => {
  open(liveTransports());
  next();
  assert.ok(screen.getByText(en.dashboard.nameRequired));
  assert.ok(
    document.activeElement === screen.getByLabelText(en.dashboard.nameLabel, { exact: false }),
  );
  type(en.dashboard.nameLabel, "Launch");
  next();
  const heading = await step(1);
  assert.ok(document.activeElement === heading);
  const aspect = screen.getByLabelText(copy.aspectRatio) as HTMLSelectElement;
  assert.equal(aspect.value, "9:16");
  fireEvent.change(screen.getByLabelText(copy.platform), { target: { value: "landscape" } });
  assert.equal(aspect.value, "16:9");
  next();
  await step(2);
  next();
  assert.ok(screen.getByText(copy.promptRequired));
  type(copy.promptLabel, "x".repeat(2001));
  next();
  assert.ok(screen.getByText(copy.promptTooLong));
  type(copy.promptLabel, PROMPT);
  next();
  await step(3);
  const review = document.querySelector("dl")!.textContent!;
  for (const text of [
    "Launch",
    PROMPT,
    "Landscape video",
    copy.aspectRatios["16:9"],
    copy.durationValue(30),
  ])
    assert.ok(review.includes(text), text);
});

test("without a planner the project is created, the state is explained and no run starts", async () => {
  const names: string[] = [];
  let starts = 0;
  const refuse = async () => {
    starts += 1;
    return { ok: false as const, status: 500, message: "not used" };
  };
  open(
    liveTransports({
      ...library(readyVideo({ id: ANALYSIS_MEDIA })),
      loadAnalysis: analysed,
      projects: {
        createProject: async (name) => {
          names.push(name);
          return { ok: true, data: liveProject({ name }) };
        },
      },
      agentRuns: { start: refuse },
    }),
  );
  await fill();
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await step(4);
  await screen.findByText(copy.ready);
  assert.deepEqual(names, ["Launch"]);
  assert.ok(screen.getByText(copy.plannerTitle));
  assert.ok(screen.getByText(copy.plannerBody));
  assert.equal(screen.queryByRole("button", { name: copy.startRun }), null);
  assert.equal(
    screen.getByRole("link", { name: copy.openEditor }).getAttribute("href"),
    `/projects/${RUN_PROJECT}/editor?media=${ANALYSIS_MEDIA}`,
  );
  assert.equal(starts, 0);
  assert.equal(readDraft(window.localStorage, USER)?.prompt, PROMPT, "the prompt is kept");
});

test("a failed creation keeps the draft on the review step", async () => {
  open(
    liveTransports({
      projects: { createProject: async () => ({ ok: false, status: 401, message: "x" }) },
    }),
  );
  await fill();
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await screen.findByText(copy.createError);
  assert.ok(screen.getByText(en.dashboard.signInRequired));
  assert.equal(readDraft(window.localStorage, USER)?.projectId, null);
});

test("a draft is restored for its owner, and discarding it starts over", async () => {
  open(liveTransports());
  await fill();
  cleanup();
  open(liveTransports());
  await screen.findByText(copy.draftRestored);
  await step(3);
  assert.ok(document.querySelector("dl")!.textContent!.includes(PROMPT));
  fireEvent.click(screen.getByRole("button", { name: copy.discardDraft }));
  await step(0);
  assert.equal(window.localStorage.getItem(draftKey(USER)), null);
});

for (const blocked of ["storage object", "storage method"] as const)
  test(`the wizard keeps the draft in memory when a ${blocked} throws`, async () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    const deny = () => {
      throw new DOMException("Access is denied for this document.", "SecurityError");
    };
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get:
        blocked === "storage object"
          ? deny
          : () => ({ getItem: deny, setItem: deny, removeItem: deny }),
    });
    try {
      const paths = open(
        liveTransports({
          ...library(readyVideo({ id: ANALYSIS_MEDIA })),
          projects: created,
          loadAnalysis: analysed,
        }),
        { agent: planner([]) },
      );
      await fill();
      assert.ok(document.querySelector("dl")!.textContent!.includes(PROMPT));
      fireEvent.click(screen.getByRole("button", { name: copy.create }));
      await screen.findByText(copy.ready);
      fireEvent.click(screen.getByRole("button", { name: copy.startRun }));
      await waitFor(() => assert.deepEqual(paths, [`/projects/${RUN_PROJECT}/runs/${RUN_ID}`]));
    } finally {
      cleanup();
      if (original) Object.defineProperty(window, "localStorage", original);
      else Reflect.deleteProperty(window, "localStorage");
    }
  });

test("a restored draft cannot be discarded while its project is being created", async () => {
  open(liveTransports());
  await fill();
  cleanup();
  let finish!: (result: Awaited<ReturnType<typeof created.createProject>>) => void;
  open(
    liveTransports({
      projects: { createProject: () => new Promise((resolve) => (finish = resolve)) },
    }),
  );
  const discard = await screen.findByRole("button", { name: copy.discardDraft });
  assert.equal((discard as HTMLButtonElement).disabled, false);
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  assert.equal((discard as HTMLButtonElement).disabled, true);
  fireEvent.click(discard);
  await act(async () => finish({ ok: true, data: liveProject() }));
  await step(4);
  const saved = readDraft(window.localStorage, USER);
  assert.equal(saved?.projectId, RUN_PROJECT);
  assert.equal(saved?.prompt, PROMPT, "the created project keeps its own draft");
});

test("a failed creation lets a restored draft be discarded again", async () => {
  open(liveTransports());
  await fill();
  cleanup();
  open(liveTransports());
  await screen.findByText(copy.draftRestored);
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await screen.findByText(copy.createError);
  fireEvent.click(screen.getByRole("button", { name: copy.discardDraft }));
  await step(0);
  assert.equal(window.localStorage.getItem(draftKey(USER)), null);
});

test("with a planner the run waits for the analysis, then starts with the whole brief", async () => {
  const requests: AgentPromptRequest[] = [];
  let analysis: LiveTransports["loadAnalysis"] = async () => ({
    ok: false,
    status: 404,
    message: "not found",
  });
  const events = new Set<Parameters<LiveTransports["jobEvents"]["subscribe"]>[1]>();
  const paths = open(
    liveTransports({
      ...library(readyVideo({ id: ANALYSIS_MEDIA })),
      projects: created,
      loadAnalysis: (...args) => analysis(...args),
      jobEvents: {
        subscribe(_project, listener) {
          events.add(listener);
          return () => void events.delete(listener);
        },
      },
    }),
    { agent: planner(requests) },
  );
  await fill();
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await screen.findByText(copy.waitingAnalysis);
  const start = screen.getByRole("button", { name: copy.startRun });
  assert.equal(start.getAttribute("aria-disabled"), "true");
  fireEvent.click(start);
  await act(async () => undefined);
  assert.equal(requests.length, 0, "no run before the analysis is complete");

  analysis = analysed;
  await act(async () => {
    for (const listener of events) listener.event({ kind: "state" } as never);
  });
  await screen.findByText(copy.ready);
  fireEvent.click(screen.getByRole("button", { name: copy.startRun }));
  await waitFor(() => assert.deepEqual(paths, [`/projects/${RUN_PROJECT}/runs/${RUN_ID}`]));
  assert.deepEqual(requests, [
    {
      prompt: PROMPT,
      brief: { platform: "tiktok", aspectRatio: "9:16", durationSeconds: 45 },
      timelineId: RUN_TIMELINE,
      stateSha256: "b".repeat(64),
    },
  ]);
  assert.equal(window.localStorage.getItem(draftKey(USER)), null, "a started draft is cleared");
});

test("a planner that disappears before the start turns into the unavailable state", async () => {
  const paths = open(
    liveTransports({
      ...library(readyVideo({ id: ANALYSIS_MEDIA })),
      projects: created,
      loadAnalysis: analysed,
    }),
    {
      agent: {
        ...planner([]),
        startFromPrompt: async () => unavailable("PLANNER_NOT_CONFIGURED", "x", {}),
      },
    },
  );
  await fill();
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await screen.findByText(copy.ready);
  fireEvent.click(screen.getByRole("button", { name: copy.startRun }));
  await screen.findByText(copy.plannerTitle);
  assert.deepEqual(paths, []);
});

test("footage that cannot be processed blocks the start and links to its details", async () => {
  open(
    liveTransports({
      ...library(readyVideo({ id: ANALYSIS_MEDIA, validationStatus: "rejected" })),
      projects: created,
    }),
    { agent: planner([]) },
  );
  await fill();
  fireEvent.click(screen.getByRole("button", { name: copy.create }));
  await screen.findByText(copy.mediaFailed);
  assert.equal(
    screen.getByRole("link", { name: copy.openMedia }).getAttribute("href"),
    `/projects/${RUN_PROJECT}/media/${ANALYSIS_MEDIA}`,
  );
  assert.equal(
    screen.getByRole("button", { name: copy.startRun }).getAttribute("aria-disabled"),
    "true",
  );
});

for (const language of ["en", "ar"] as const)
  test(`an inspection that ran out of retries is shown as failed (${language})`, async () => {
    const text = messagesFor(language).newProject;
    window.localStorage.setItem(
      draftKey(USER),
      JSON.stringify({
        step: 3,
        name: "Launch",
        prompt: PROMPT,
        brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
        projectId: RUN_PROJECT,
      }),
    );
    const events = new Set<Parameters<LiveTransports["jobEvents"]["subscribe"]>[1]>();
    const reads: string[][] = [];
    let job: InspectionJob = {
      jobId: RUN_ID,
      jobType: "media.inspect",
      status: "Retrying",
      attempt: 2,
      reason: null,
      createdAt: "1700000000000",
      updatedAt: "1700000000000",
      sequence: 4,
    };
    open(
      liveTransports({
        // An operational failure never updates the media row: only the job records it.
        ...library(
          readyVideo({
            id: ANALYSIS_MEDIA,
            validationStatus: "pending",
            inspectionStatus: "pending",
            previews: { proxy: false, poster: false, sprite: false },
          }),
        ),
        jobs: {
          ...liveTransports().jobs,
          snapshot: async (project, media) => {
            reads.push([project, media]);
            return job;
          },
        },
        jobEvents: {
          subscribe(_project, listener) {
            events.add(listener);
            return () => void events.delete(listener);
          },
        },
      }),
      { agent: planner([]), language },
    );
    await screen.findByText(text.waitingPrepare);
    assert.equal(screen.queryByRole("link", { name: text.openMedia }), null);

    job = { ...job, status: "Failed", attempt: 3, reason: "processing_failed", sequence: 6 };
    await act(async () => {
      for (const listener of events) listener.event({ kind: "state" } as never);
    });
    await screen.findByText(text.mediaFailed);
    assert.ok(screen.getByText(text.checkStatus.failed));
    assert.equal(
      screen.getByRole("link", { name: text.openMedia }).getAttribute("href"),
      `/projects/${RUN_PROJECT}/media/${ANALYSIS_MEDIA}`,
    );
    assert.ok(reads.length > 0);
    assert.ok(reads.every((read) => read.join() === [RUN_PROJECT, ANALYSIS_MEDIA].join()));
  });

for (const language of ["en", "ar"] as const)
  test(`a dead preview job is shown as failed and can be retried (${language})`, async () => {
    const text = messagesFor(language).newProject;
    window.localStorage.setItem(
      draftKey(USER),
      JSON.stringify({
        step: 3,
        name: "Launch",
        prompt: PROMPT,
        brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
        projectId: RUN_PROJECT,
      }),
    );
    const events = new Set<Parameters<LiveTransports["jobEvents"]["subscribe"]>[1]>();
    let job: DerivationJob = {
      jobId: RUN_ID,
      jobType: "media.derive",
      status: "Running",
      attempt: 3,
      reason: null,
      createdAt: "1700000000000",
      updatedAt: "1700000000000",
      sequence: 4,
    };
    let unavailable = false;
    let accept = false;
    const retries: string[][] = [];
    open(
      liveTransports({
        ...library(
          readyVideo({
            id: ANALYSIS_MEDIA,
            previews: { proxy: false, poster: false, sprite: false },
          }),
        ),
        jobs: {
          ...liveTransports().jobs,
          derivation: async () => {
            if (unavailable) throw new Error("offline");
            return job;
          },
          retryDerivation: async (project, media) => {
            retries.push([project, media]);
            if (!accept) throw new Error("refused");
            job = { ...job, jobId: RUN_TIMELINE, status: "Queued", reason: null, sequence: 1 };
            return job;
          },
        },
        jobEvents: {
          subscribe(_project, listener) {
            events.add(listener);
            return () => void events.delete(listener);
          },
        },
      }),
      { agent: planner([]), language },
    );
    const changed = () =>
      act(async () => {
        for (const listener of events) listener.event({ kind: "state" } as never);
      });
    // The stepper also says "In progress", so read the row of this check.
    const prepare = () => screen.getByText(text.checks.prepare).parentElement?.textContent;
    const row = (status: keyof typeof text.checkStatus) =>
      text.checks.prepare + text.checkStatus[status];
    await screen.findByText(text.waitingPrepare);
    assert.equal(prepare(), row("working"));
    assert.equal(screen.queryByRole("button", { name: text.retryPreparation }), null);

    job = { ...job, status: "Failed", reason: "processing_failed", sequence: 6 };
    await changed();
    await screen.findByText(text.preparationFailed);
    assert.equal(prepare(), row("failed"));
    assert.equal(
      screen.getByRole("link", { name: text.openMedia }).getAttribute("href"),
      `/projects/${RUN_PROJECT}/media/${ANALYSIS_MEDIA}`,
    );

    // A failed read keeps the known failure instead of going back to "In progress".
    unavailable = true;
    await changed();
    await screen.findByText(text.readinessFailed);
    assert.equal(prepare(), row("failed"));
    unavailable = false;

    fireEvent.click(screen.getByRole("button", { name: text.retryPreparation }));
    assert.equal((await screen.findByRole("alert")).textContent, text.retryPreparationFailed);
    assert.equal(prepare(), row("failed"));

    accept = true;
    fireEvent.click(screen.getByRole("button", { name: text.retryPreparation }));
    await screen.findByText(text.waitingPrepare);
    assert.equal(document.activeElement?.textContent, text.waitingPrepare);
    assert.equal(prepare(), row("working"));
    assert.equal(screen.queryByRole("alert"), null);
    assert.equal(screen.queryByRole("button", { name: text.retryPreparation }), null);
    assert.deepEqual(retries, [
      [RUN_PROJECT, ANALYSIS_MEDIA],
      [RUN_PROJECT, ANALYSIS_MEDIA],
    ]);
  });

for (const role of ["editor", "viewer"] as const)
  test(`the wizard offers the preparation retry to the roles that may use it (${role})`, async () => {
    window.localStorage.setItem(
      draftKey(USER),
      JSON.stringify({
        step: 3,
        name: "Launch",
        prompt: PROMPT,
        brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
        projectId: RUN_PROJECT,
      }),
    );
    open(
      liveTransports({
        ...library(
          readyVideo({
            id: ANALYSIS_MEDIA,
            previews: { proxy: false, poster: false, sprite: false },
          }),
        ),
        projects: {
          ...liveTransports().projects,
          listProjects: async () => ({
            ok: true,
            data: [{ ...liveProject(), id: RUN_PROJECT, role }],
          }),
        },
        jobs: {
          ...liveTransports().jobs,
          derivation: async () => ({
            jobId: RUN_ID,
            jobType: "media.derive",
            status: "Failed",
            attempt: 3,
            reason: "processing_failed",
            createdAt: "1700000000000",
            updatedAt: "1700000000000",
            sequence: 6,
          }),
        },
      }),
      { agent: planner([]) },
    );
    const allowed = role === "editor";
    await screen.findByText(allowed ? copy.preparationFailed : copy.preparationFailedViewer);
    assert.equal(Boolean(screen.queryByRole("button", { name: copy.retryPreparation })), allowed);
  });

test("an uploaded video stays visible when its first job read fails", async () => {
  window.localStorage.setItem(
    draftKey(USER),
    JSON.stringify({
      step: 3,
      name: "Launch",
      prompt: PROMPT,
      brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
      projectId: RUN_PROJECT,
    }),
  );
  open(
    liveTransports({
      ...library(
        readyVideo({
          id: ANALYSIS_MEDIA,
          previews: { proxy: false, poster: false, sprite: false },
        }),
      ),
      jobs: {
        ...liveTransports().jobs,
        derivation: async () => {
          throw new Error("offline");
        },
      },
    }),
    { agent: planner([]) },
  );
  await screen.findByText(copy.readinessFailed);
  assert.ok(screen.getByText(copy.waitingPrepare));
  assert.equal(screen.queryByText(copy.waitingUpload), null);
});

test("a saved project continues with its footage, and a deleted one can be replaced", async () => {
  const saved = JSON.stringify({
    step: 3,
    name: "Launch",
    prompt: PROMPT,
    brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
    projectId: RUN_PROJECT,
  });
  window.localStorage.setItem(draftKey(USER), saved);
  open(liveTransports());
  await screen.findByText(copy.waitingUpload);
  cleanup();
  open(liveTransports({ projects: { listProjects: async () => ({ ok: true, data: [] }) } }));
  await screen.findByText(copy.projectMissing);
  fireEvent.click(screen.getAllByRole("button", { name: copy.startAnother }).at(-1)!);
  await step(0);
});

test("the planner state is localized in Arabic", async () => {
  const ar = messagesFor("ar").newProject;
  window.localStorage.setItem(
    draftKey(USER),
    JSON.stringify({
      step: 3,
      name: "إطلاق",
      prompt: "احتفظ بأقوى اللحظات",
      brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
      projectId: RUN_PROJECT,
    }),
  );
  open(liveTransports(), { language: "ar" });
  await screen.findByText(ar.plannerTitle);
  assert.ok(screen.getByText(ar.plannerBody));
});

/** Opens the footage step of a saved project whose analysis the test controls. */
function openFootage(language: "en" | "ar" = "en", videos = [readyVideo({ id: ANALYSIS_MEDIA })]) {
  window.localStorage.setItem(
    draftKey(USER),
    JSON.stringify({
      step: 3,
      name: "Launch",
      prompt: PROMPT,
      brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
      projectId: RUN_PROJECT,
    }),
  );
  const text = messagesFor(language).newProject;
  const requests: AgentPromptRequest[] = [];
  const events = new Set<Parameters<LiveTransports["jobEvents"]["subscribe"]>[1]>();
  let analysis: LiveTransports["loadAnalysis"] = async () => ({
    ok: false,
    status: 404,
    message: "not found",
  });
  const paths = open(
    liveTransports({
      ...library(...videos),
      loadAnalysis: (...args) => analysis(...args),
      jobEvents: {
        subscribe(_project, listener) {
          events.add(listener);
          return () => void events.delete(listener);
        },
      },
    }),
    { agent: planner(requests), language },
  );
  const row = (check: keyof typeof text.checks) =>
    screen.getByText(text.checks[check]).parentElement?.textContent;
  return {
    text,
    paths,
    requests,
    /** Changes the answer without an event, as a finished analysis job does. */
    answer: (next: LiveTransports["loadAnalysis"]) => void (analysis = next),
    async change(next: LiveTransports["loadAnalysis"]) {
      analysis = next;
      await act(async () => {
        for (const listener of events) listener.event({ kind: "state" } as never);
      });
    },
    start: () => screen.getByRole("button", { name: text.startRun }),
    rows: (
      analysisStatus: keyof typeof text.checkStatus,
      silenceStatus: keyof typeof text.checkStatus,
    ) => {
      assert.equal(row("analysis"), text.checks.analysis + text.checkStatus[analysisStatus]);
      assert.equal(row("silence"), text.checks.silence + text.checkStatus[silenceStatus]);
    },
  };
}
const answers =
  (...sections: Parameters<typeof analysisDocument>): LiveTransports["loadAnalysis"] =>
  async () => ({ ok: true, data: analysisDocument(...sections) });

for (const language of ["en", "ar"] as const)
  for (const [audio, status, message] of [
    ["completed", "done", "ready"],
    ["failed", "unavailable", "readyWithoutSilence"],
    ["unmeasured", "unavailable", "readyWithoutSilence"],
  ] as const)
    test(`a transcript that completes first waits for the silence: ${audio} (${language})`, async () => {
      const view = openFootage(language);
      const { text } = view;
      await screen.findByText(text.waitingAnalysis);
      view.rows("working", "working");

      await view.change(answers("completed", "pending"));
      await waitFor(() => view.rows("done", "working"));
      assert.ok(screen.getByText(text.waitingAnalysis));
      assert.equal(view.start().getAttribute("aria-disabled"), "true");
      fireEvent.click(view.start());
      await act(async () => undefined);
      assert.equal(view.requests.length, 0, "no run without a final silence state");

      await view.change(answers("completed", audio));
      const announced = await screen.findByText(text[message]);
      assert.equal(announced.getAttribute("role"), "status");
      view.rows("done", status);
      assert.equal(screen.queryByRole("alert"), null);
      assert.equal(screen.queryByRole("link", { name: text.openMedia }), null);
      assert.equal(view.start().getAttribute("aria-disabled"), null);
      fireEvent.click(view.start());
      await waitFor(() =>
        assert.deepEqual(view.paths, [`/projects/${RUN_PROJECT}/runs/${RUN_ID}`]),
      );
      assert.equal(view.requests.length, 1);
    });

for (const audio of ["completed", "failed"] as const)
  test(`silence that ends first (${audio}) still waits for the transcript`, async () => {
    const view = openFootage();
    await view.change(answers("pending", audio));
    await waitFor(() => view.rows("working", audio === "completed" ? "done" : "unavailable"));
    assert.ok(screen.getByText(copy.waitingAnalysis));
    assert.equal(view.start().getAttribute("aria-disabled"), "true");
    await view.change(answers("completed", audio));
    await screen.findByText(audio === "completed" ? copy.ready : copy.readyWithoutSilence);
  });

for (const [audio, status] of [
  ["pending", "working"],
  ["completed", "done"],
  ["failed", "unavailable"],
] as const)
  test(`a failed transcript blocks the start whatever the silence says (${audio})`, async () => {
    const view = openFootage();
    await view.change(answers("failed", audio));
    await screen.findByText(copy.mediaFailed);
    view.rows("failed", status);
    assert.ok(screen.getByRole("link", { name: copy.openMedia }));
    assert.equal(view.start().getAttribute("aria-disabled"), "true");
  });

test("a failed read keeps the known state while the silence is pending", async () => {
  const view = openFootage();
  await view.change(answers("completed", "pending"));
  await waitFor(() => view.rows("done", "working"));
  await view.change(async () => ({ ok: false, status: 503, message: "offline" }));
  await screen.findByText(copy.readinessFailed);
  view.rows("done", "working");
  assert.equal(view.start().getAttribute("aria-disabled"), "true");
  await view.change(answers("completed", "completed"));
  await screen.findByText(copy.ready);
  assert.equal(screen.queryByText(copy.readinessFailed), null);
});

test("without job events the poll finds the end of the silence analysis, and of a retry", async () => {
  const view = openFootage();
  await view.change(answers("completed", "pending"));
  await waitFor(() => view.rows("done", "working"));
  view.answer(answers("completed", "failed"));
  await screen.findByText(copy.readyWithoutSilence, {}, { timeout: 10_000 });
  view.answer(answers("completed", "completed"));
  await screen.findByText(copy.ready, {}, { timeout: 10_000 });
  view.rows("done", "done");
});

test("a silence analysis that runs again makes the footage wait again", async () => {
  const view = openFootage();
  await view.change(answers("completed", "failed"));
  await screen.findByText(copy.readyWithoutSilence);
  await view.change(answers("completed", "pending"));
  await screen.findByText(copy.waitingAnalysis);
  assert.equal(view.start().getAttribute("aria-disabled"), "true");
});

test("another video does not inherit the silence state of the first one", async () => {
  const other = readyVideo({ id: RUN_TIMELINE, displayFilename: "other.mp4" });
  const view = openFootage("en", [readyVideo({ id: ANALYSIS_MEDIA }), other]);
  await view.change(answers("completed", "completed"));
  await screen.findByText(copy.ready);
  view.answer(() => new Promise(() => undefined));
  fireEvent.change(screen.getByLabelText(copy.sourceLabel), { target: { value: RUN_TIMELINE } });
  view.rows("waiting", "waiting");
  assert.equal(view.start().getAttribute("aria-disabled"), "true");
});
