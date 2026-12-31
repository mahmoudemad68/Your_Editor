import { IDBFactory } from "fake-indexeddb";
import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AgentRunAdmission, AgentRunApi } from "../agent-run-contract";
import type { AgentPromptRequest } from "../contracts/agent-port";
import type { EditorApi, EditorRender, EditorTimeline } from "../editor-contract";
import type { JobEventStream, MediaJobApi } from "../job-contract";
import { liveTransports } from "../live-transports-test-fixture";
import type { MediaLibraryApi } from "../media-library-contract";
import type { ApiResult, ProjectApi } from "../project-contract";
import { demoScenarioSummaries } from "../infrastructure/demo/scenarios";
import { createDemoWorkspace } from "../infrastructure/demo/workspace";
import { editorCopyFor } from "../presentation/editor/copy";
import { DemoEditor } from "../presentation/editor/demo-editor";
import { messagesFor } from "../presentation/i18n";
import { DemoLinkProvider } from "../presentation/editor/demo-link";
import { ManualEditor } from "../presentation/manual-editor";
import { useEditorController } from "../presentation/editor/use-editor-controller";
import { initialCaptionStyle } from "../presentation/editor/panels/caption-style";
import { PreferencesProvider, usePreferenceStore } from "../presentation/preferences-provider";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { proxyError } from "../contracts/proxy-errors";
import { capabilityArabic, capabilityEnglish } from "../presentation/editor/capability-copy";
import { proxyEditor } from "./editor-proxy";
import { createLiveWorkspace } from "./live-capabilities";

afterEach(cleanup);

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const TIMELINE = "018f6b6e-7c3a-7000-8000-000000000002";
const CLIP = "018f6b6e-7c3a-7000-8000-000000000003";
const MEDIA = "018f6b6e-7c3a-7000-8000-000000000004";

const fixture = (
  sha = "a",
  {
    durationUs = "2000000",
    frameRate = { numerator: "30", denominator: "1" },
  }: { durationUs?: string; frameRate?: { numerator: string; denominator: string } } = {},
): EditorTimeline => ({
  stateSha256: sha.repeat(64),
  timeline: {
    id: TIMELINE,
    projectId: PROJECT,
    composition: { width: 640, height: 360, durationUs, frameRate },
    tracks: [
      {
        id: TIMELINE,
        clips: [
          { id: CLIP, sourceId: MEDIA, inPoint: "0", outPoint: durationUs, timelineStartUs: "0" },
        ],
      },
    ],
  },
});

interface Edit {
  operation: string;
  body: Record<string, unknown>;
}

/** A live workspace whose editor transport is scripted; nothing reaches a network. */
function liveWorkspace(
  options: {
    edit?: (edit: Edit) => ApiResult<EditorTimeline>;
    reads?: EditorTimeline[];
    read?: EditorApi["read"];
    listProjects?: ProjectApi["listProjects"];
    startRender?: EditorApi["render"];
    startRun?: AgentRunApi["start"];
  } = {},
) {
  const edits: Edit[] = [];
  const reads: string[] = [];
  const ok = <T,>(data: T) => (async () => ({ ok: true, data }) as ApiResult<T>) as never;
  const queue = [...(options.reads ?? [])];
  const editor: EditorApi = {
    create: ok(fixture()),
    read:
      options.read ??
      (async (_project, id) => {
        reads.push(id);
        return { ok: true, data: queue.shift() ?? fixture() };
      }),
    edit: async (_project, _id, operation, body) => {
      const edit = { operation, body: body as unknown as Record<string, unknown> };
      edits.push(edit);
      return options.edit?.(edit) ?? { ok: true, data: fixture("b") };
    },
    render:
      options.startRender ?? ok({ jobId: MEDIA, status: "Queued", attempt: 0, updatedAt: "1" }),
    job: ok({ jobId: MEDIA, status: "Queued", attempt: 0, updatedAt: "1" }),
    cancel: ok({ jobId: MEDIA, status: "Cancelled", attempt: 0, updatedAt: "1" }),
    download: ok({ previewUrl: "p", downloadUrl: "d", expiresInSeconds: 60 }),
  };
  const projects = {
    listProjects:
      options.listProjects ?? ok([{ id: PROJECT, name: "Launch interview", role: "owner" }]),
  } as unknown as ProjectApi;
  const media: MediaLibraryApi = { listMedia: ok([]), getMediaPreview: ok({}) };
  const jobs: MediaJobApi = {
    snapshot: async () => null,
    retry: async () => {
      throw new Error("not used");
    },
    derivation: async () => null,
    retryDerivation: async () => {
      throw new Error("not used");
    },
  };
  const jobEvents: JobEventStream = { subscribe: () => () => undefined };
  const workspace = createLiveWorkspace({
    projects,
    media,
    editor,
    silence: liveTransports().silence,
    jobs,
    jobEvents,
    agentRuns: liveTransports({
      agentRuns: options.startRun ? { start: options.startRun } : {},
    }).agentRuns,
    agentRunEvents: liveTransports().agentRunEvents,
    loadAnalysis: async () => ({ ok: false, status: 404, message: "Analysis is not available." }),
  });
  return { workspace, edits, reads };
}

function renderLive(
  live: ReturnType<typeof liveWorkspace>,
  dir?: "rtl",
  timelineId: string | null = TIMELINE,
) {
  return render(
    <div dir={dir}>
      <WorkspaceProvider capabilities={live.workspace}>
        <ManualEditor
          projectId={PROJECT}
          {...(timelineId ? { initialTimelineId: timelineId } : {})}
        />
      </WorkspaceProvider>
    </div>,
  );
}

const timelineRegion = () => screen.findByRole("region", { name: "Timeline" });
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const clipButton = () => document.querySelector<HTMLButtonElement>(`[data-clip-id="${CLIP}"]`)!;

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

for (const intent of ["panel", "audio"] as const) {
  test(`switching editor language keeps the timeline and in-flight ${intent} save`, async () => {
    const live = liveWorkspace();
    const save = deferred<string>();
    const { result, unmount } = renderHook(
      () => ({
        preferences: usePreferenceStore(),
        controller: useEditorController({
          api: live.workspace.editor,
          history: null,
          projectId: PROJECT,
          initialTimelineId: TIMELINE,
        }),
      }),
      {
        wrapper: ({ children }) => (
          <PreferencesProvider language="en">{children}</PreferencesProvider>
        ),
      },
    );
    try {
      await waitFor(() => assert.equal(result.current.controller.saveState, "saved"));
      const stored = result.current.controller.stored;
      assert.deepEqual(live.reads, [TIMELINE]);
      let signal: AbortSignal | undefined;
      let pending: Promise<string | null> | undefined;
      act(() => {
        pending = result.current.controller.runPanelAction(intent, (active) => {
          signal = active;
          return save.promise;
        });
      });
      assert.ok(signal);
      assert.equal(result.current.controller.busy, true);
      act(() => result.current.preferences.setLanguage("ar"));
      assert.deepEqual(live.reads, [TIMELINE]);
      assert.equal(signal.aborted, false);
      assert.equal(result.current.controller.stored, stored);
      await act(async () => {
        save.resolve("saved");
        assert.equal(await pending, "saved");
      });
      assert.equal(result.current.controller.busy, false);
    } finally {
      act(() => result.current.preferences.setLanguage("en"));
      unmount();
    }
  });
}

for (const status of [404, 500]) {
  test(`project bar keeps Reload available after a timeline ${status} and retries the requested ID`, async () => {
    const projects = deferred<Awaited<ReturnType<ProjectApi["listProjects"]>>>();
    const firstRead = deferred<ApiResult<EditorTimeline>>();
    const retryRead = deferred<ApiResult<EditorTimeline>>();
    const reads: string[] = [];
    renderLive(
      liveWorkspace({
        listProjects: () => projects.promise,
        read: (_project, id) => {
          reads.push(id);
          return reads.length === 1 ? firstRead.promise : retryRead.promise;
        },
      }),
    );
    const bar = within(screen.getByRole("region", { name: "Project bar" }));
    assert.equal(bar.getByRole("status").textContent, "Loading…");
    assert.equal(bar.queryByRole("button", { name: "Reload saved timeline" }), null);
    assert.equal(bar.queryByTitle("Saved timeline state"), null);

    await act(() => projects.resolve({ ok: true, data: [] }));
    assert.equal(bar.queryByText("Owner"), null);

    await act(() => firstRead.resolve({ ok: false, status, message: "Timeline unavailable" }));
    assert.equal(bar.getByRole("status").textContent, "Not loaded");
    assert.equal(bar.queryByTitle("Saved timeline state"), null);
    const reload = bar.getByRole<HTMLButtonElement>("button", { name: "Reload saved timeline" });
    assert.equal(reload.disabled, false);

    fireEvent.click(reload);
    assert.equal(bar.getByRole("status").textContent, "Loading…");
    assert.equal(reload.getAttribute("aria-disabled"), "true");
    fireEvent.click(reload);
    assert.deepEqual(reads, [TIMELINE, TIMELINE]);
    await act(() => retryRead.resolve({ ok: true, data: fixture() }));
    assert.equal(bar.getByRole("status").textContent, "Saved");
    assert.equal(bar.getByTitle("Saved timeline state").textContent, "State aaaaaaaa");
    assert.equal(bar.getByRole("button", { name: "Reload saved timeline" }), reload);
    assert.equal(reload.getAttribute("aria-disabled"), null);
  });
}

for (const role of ["owner", null] as const) {
  test(`project bar keeps an empty route compact when the project role settles to ${role}`, async () => {
    const projects = deferred<Awaited<ReturnType<ProjectApi["listProjects"]>>>();
    const live = liveWorkspace({ listProjects: () => projects.promise });
    renderLive(live, undefined, null);
    const bar = within(screen.getByRole("region", { name: "Project bar" }));
    const verifyEmptyTimeline = () => {
      assert.equal(bar.getByRole("status").textContent, "No timeline yet");
      assert.equal(bar.queryByText("Reload"), null);
      assert.equal(bar.queryByTitle("Saved timeline state"), null);
      assert.deepEqual(live.reads, []);
    };
    verifyEmptyTimeline();
    assert.equal(bar.queryByText("Owner"), null);
    await act(() =>
      projects.resolve({
        ok: true,
        data: role
          ? [{ id: PROJECT, name: "Launch interview", role, createdAt: "0", updatedAt: "0" }]
          : [],
      }),
    );
    verifyEmptyTimeline();
    assert.equal(Boolean(bar.queryByText("Owner")), Boolean(role));
  });
}

test("project breadcrumb keeps the full late title on the same link and reveals it on focus", async () => {
  const name =
    "مشروع مراجعة واجهة تحرير الفيديو الطويل للتأكد من ظهور اسم المشروع كاملًا عند التفاف السطر وإظهار قائمة أدوات التحرير";
  const projects = deferred<Awaited<ReturnType<ProjectApi["listProjects"]>>>();
  renderLive(liveWorkspace({ listProjects: () => projects.promise }), "rtl", null);
  const breadcrumb = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
  const link = breadcrumb.getByRole("link", { name: "Project" });
  const label = link.querySelector("bdi");
  assert.equal(label?.getAttribute("dir"), "auto");
  assert.ok(label?.classList.contains("truncate"));
  const tooltip = within(link.closest("li")!).getByRole("tooltip", { hidden: true });
  assert.equal(tooltip.hidden, true);
  await act(() => link.focus());
  await act(() =>
    projects.resolve({
      ok: true,
      data: [{ id: PROJECT, name, role: "owner", createdAt: "0", updatedAt: "0" }],
    }),
  );
  assert.equal(breadcrumb.getByRole("link", { name }), link);
  assert.equal(document.activeElement, link);
  assert.equal(label.textContent, name);
  assert.equal(link.getAttribute("href"), `/projects/${PROJECT}`);
  assert.equal(link.hasAttribute("aria-describedby"), false);
  assert.equal(tooltip.hidden, false);
  assert.equal(tooltip.textContent, name);
  fireEvent.keyDown(link, { key: "Escape" });
  assert.equal(tooltip.hidden, true);
});

test("editor layout exposes its landmarks, toolbars, panels and track headers", async () => {
  renderLive(liveWorkspace());
  await timelineRegion();
  const main = screen.getByRole("main", { name: "Video editor" });
  assert.ok(main.hasAttribute("data-editor-root"));
  const headings = within(main).getAllByRole("heading", { level: 1 });
  assert.equal(headings.length, 1);
  assert.equal(headings[0]?.textContent, "Launch interview");
  for (const name of ["Project bar", "Preview", "Timeline", "Activity and exports"])
    assert.ok(screen.getByRole("region", { name }), name);
  for (const name of ["Editing tools", "Playback controls", "Timeline tools"])
    assert.ok(screen.getByRole("toolbar", { name }), name);
  assert.ok(screen.getByRole("complementary", { name: "Inspector and assistant" }));
  assert.ok(screen.getByRole("tablist", { name: "Inspector and assistant" }));
  for (const name of ["Video", "Audio", "Text", "Overlay", "Captions"]) {
    const header = screen.getByRole("group", { name: `${name} track` });
    for (const action of ["Lock", "Mute", "Solo", "Hide"])
      assert.ok(
        within(header).getByRole("button", { name: `${action} ${name} track`, pressed: false }),
      );
  }
  const projectBar = screen.getByRole("region", { name: "Project bar" });
  assert.ok(within(projectBar).getByRole("status").textContent?.includes("Saved"));
  assert.ok(screen.getByRole("slider", { name: "Timeline scrubber" }));
  assert.equal(
    screen.getByRole("radio", { name: "Composition preview" }).hasAttribute("disabled"),
    false,
  );
});

test("time axis stays left to right inside a right-to-left interface", async () => {
  renderLive(liveWorkspace(), "rtl");
  const region = await timelineRegion();
  const axis = region.querySelector("[data-time-direction]");
  assert.ok(axis);
  assert.equal(axis.getAttribute("dir"), "ltr");
  assert.equal(axis.getAttribute("data-time-direction"), "ltr");
  assert.equal(region.closest("[dir]")?.getAttribute("dir"), "rtl");
  // Media transport keeps its order too (play/step direction matches the time axis).
  const transport = screen.getByRole("toolbar", { name: "Playback controls" });
  assert.equal(transport.getAttribute("dir"), "ltr");
  const buttons = within(transport)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
  assert.deepEqual(buttons.slice(0, 3), ["Previous frame", "Play", "Next frame"]);
  // Current time and duration are named by visible-to-AT text, not aria-label on a span.
  assert.match(transport.textContent ?? "", /Current time 00:00:00:00 \/ , duration 00:00:02:00/);
  assert.equal(transport.querySelector("span[aria-label]"), null);
});

for (const { durationUs, frameRate, visibleLabels, tickCount } of [
  {
    durationUs: "5400000",
    frameRate: { numerator: "30", denominator: "1" },
    visibleLabels: ["00:00", "00:01", "00:02", "00:03", "00:04", "00:06"],
    tickCount: 7,
  },
  {
    durationUs: "120000000",
    frameRate: { numerator: "30000", denominator: "1001" },
    visibleLabels: ["00:00", "00:30", "01:00", "01:30", "02:00"],
    tickCount: 5,
  },
]) {
  test(`narrow ruler keeps the last label and every tick at ${durationUs} µs`, async (t) => {
    // Happy DOM has no layout. Model the measured label box (including its padding)
    // after the current right-edge translation in a 390px viewport with 24px of gutters.
    const rulerWidth = 366;
    const labelWidth = 41;
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    t.mock.method(HTMLElement.prototype, "getBoundingClientRect", function (this: HTMLElement) {
      if (
        !this.classList.contains("timecode") ||
        !this.parentElement?.classList.contains("overflow-clip")
      )
        return getRect.call(this);
      const position = (Number.parseFloat(this.style.left) / 100) * rulerWidth;
      return new window.DOMRect(Math.min(position, rulerWidth - labelWidth), 0, labelWidth, 24);
    });

    renderLive(liveWorkspace({ reads: [fixture("a", { durationUs, frameRate })] }));
    await timelineRegion();
    const ruler = screen
      .getByRole("slider", { name: "Timeline scrubber" })
      .parentElement!.querySelector(".overflow-clip")!;
    const labels = [...ruler.querySelectorAll<HTMLElement>(".timecode")];
    assert.equal(ruler.children.length - labels.length, tickCount);
    assert.deepEqual(
      labels
        .filter((label) => label.style.visibility !== "hidden")
        .map((label) => label.textContent),
      visibleLabels,
    );
  });
}

test("keyboard trim and split use frame-snapped integer microseconds", async () => {
  const live = liveWorkspace();
  renderLive(live);
  await timelineRegion();
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" });
  // Shift+→ moves ten frames at 30 fps: frame 10 starts at 333334 µs (ceil of 1e6/3).
  fireEvent.keyDown(scrubber, { key: "ArrowRight", shiftKey: true });
  assert.match(scrubber.getAttribute("aria-valuetext") ?? "", /^00:00:00:10 of/);
  clipButton().focus();
  fireEvent.keyDown(clipButton(), { key: "[", code: "BracketLeft" });
  assert.equal(field("Trim start (timeline seconds)").value, "0.333334");
  fireEvent.keyDown(scrubber, { key: "End" });
  fireEvent.keyDown(scrubber, { key: "ArrowLeft", shiftKey: true });
  fireEvent.keyDown(clipButton(), { key: "]", code: "BracketRight" });
  assert.equal(field("Trim end (timeline seconds)").value, "1.666667");
  fireEvent.keyDown(field("Trim end (timeline seconds)"), { key: "Enter" });
  await waitFor(() => assert.equal(live.edits.length, 1));
  assert.equal(live.edits[0]!.operation, "trim");
  assert.equal(live.edits[0]!.body.startUs, "333334");
  assert.equal(live.edits[0]!.body.endUs, "1666667");
  assert.equal(live.edits[0]!.body.stateSha256, "a".repeat(64));

  // Exact six-decimal typed values keep every microsecond.
  await waitFor(() => assert.equal(field("Split at (timeline seconds)").disabled, false));
  fireEvent.change(field("Split at (timeline seconds)"), { target: { value: "0.123457" } });
  fireEvent.click(screen.getByRole("button", { name: "Split clip" }));
  await waitFor(() => assert.equal(live.edits.length, 2));
  assert.equal(live.edits[1]!.body.atUs, "123457");

  // S splits at the frame that contains the playhead.
  await waitFor(() => assert.equal(field("Split at (timeline seconds)").disabled, false));
  fireEvent.keyDown(scrubber, { key: "Home" });
  for (let index = 0; index < 3; index += 1) fireEvent.keyDown(scrubber, { key: "ArrowRight" });
  clipButton().focus();
  fireEvent.keyDown(clipButton(), { key: "s", code: "KeyS" });
  await waitFor(() => assert.equal(live.edits.length, 3));
  assert.equal(live.edits[2]!.operation, "split");
  assert.equal(live.edits[2]!.body.atUs, "100000");
});

test("scrubber Page keys step whole timecode seconds without drift at 29.97", async () => {
  const ntsc = fixture("a", {
    durationUs: "10000000",
    frameRate: { numerator: "30000", denominator: "1001" },
  });
  renderLive(liveWorkspace({ reads: [ntsc] }));
  await timelineRegion();
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" }) as HTMLInputElement;
  fireEvent.keyDown(scrubber, { key: "Home" });
  for (let index = 0; index < 3; index += 1) fireEvent.keyDown(scrubber, { key: "PageUp" });
  // Three presses are exactly 90 frames: drop-frame label 00:00:03;00, slider value 90.
  assert.match(scrubber.getAttribute("aria-valuetext") ?? "", /^00:00:03;00 of 00:00:09;29/);
  assert.equal(scrubber.value, "90");
  fireEvent.keyDown(scrubber, { key: "PageDown" });
  assert.match(scrubber.getAttribute("aria-valuetext") ?? "", /^00:00:02;00 of/);
  assert.equal(scrubber.value, "60");
});

test("scrubbing and splitting above 2^53 µs keep every microsecond", async () => {
  const durationUs = String(2n ** 53n + 1_000_000n);
  const live = liveWorkspace({ reads: [fixture("a", { durationUs })] });
  renderLive(live);
  await timelineRegion();
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" }) as HTMLInputElement;
  fireEvent.keyDown(scrubber, { key: "End" });
  fireEvent.keyDown(scrubber, { key: "ArrowLeft" });
  // The slider counts frame indexes, which stay exact as doubles.
  const frame = (BigInt(durationUs) * 30n) / 1_000_000n - 1n;
  assert.equal(scrubber.value, String(frame));
  clipButton().focus();
  fireEvent.keyDown(clipButton(), { key: "s", code: "KeyS" });
  await waitFor(() => assert.equal(live.edits.length, 1));
  assert.equal(live.edits[0]!.body.atUs, String((frame * 1_000_000n + 29n) / 30n));
});

/** Opens the export dialog from the drawer and starts the render of the saved timeline. */
async function startRender(scope: HTMLElement = document.body) {
  fireEvent.click(within(scope).getByRole("button", { name: "Render saved timeline" }));
  const dialog = await screen.findByRole("dialog", { name: "Export video" });
  // Live: "Start render". Demo: the simulated "Render sample MP4".
  fireEvent.click(
    within(dialog).getByRole("button", { name: /^(Start render|Render sample MP4)$/ }),
  );
}

const announced = (text: RegExp) =>
  screen.getAllByRole("status").some((node) => text.test(node.textContent ?? ""));

/** Moves the playhead three frames in, so it sits inside the only clip. */
function playheadIntoClip() {
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" });
  fireEvent.keyDown(scrubber, { key: "Home" });
  for (let index = 0; index < 3; index += 1) fireEvent.keyDown(scrubber, { key: "ArrowRight" });
}

test("no edit runs while an export renders, and the running export stays tracked", async () => {
  const live = liveWorkspace();
  renderLive(live);
  await timelineRegion();
  await startRender();
  const job = await screen.findByRole("region", { name: "Export job" });
  assert.ok(within(job).getByRole("button", { name: "Cancel render" }));
  playheadIntoClip();
  clipButton().focus();
  // Every entry point: the clip shortcut, the global key, [ ], the field Enter and the menu.
  fireEvent.keyDown(clipButton(), { key: "s", code: "KeyS" });
  fireEvent.keyDown(document.body, { key: "S", code: "KeyS" });
  fireEvent.keyDown(clipButton(), { key: "[", code: "BracketLeft" });
  fireEvent.keyDown(field("Trim end (timeline seconds)"), { key: "Enter" });
  await waitFor(() => assert.ok(announced(/An export is rendering/)));
  assert.equal(field("Trim start (timeline seconds)").value, "0", "[ left the draft alone");
  for (const name of ["Apply trim", "Split clip", "Split at playhead"])
    assert.equal((screen.getByRole("button", { name }) as HTMLButtonElement).disabled, true, name);
  // The reason is visible next to the disabled controls, not only announced.
  const trimSection = document.getElementById("editor-trim-split")!;
  assert.match(trimSection.textContent ?? "", /An export is rendering/);
  fireEvent.keyDown(clipButton(), { key: "F10", shiftKey: true });
  const menu = await screen.findByRole("menu");
  const split = within(menu).getByRole("menuitem", { name: /Split at playhead/ });
  assert.equal(split.getAttribute("aria-disabled"), "true");
  fireEvent.click(split);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(live.edits.length, 0, "no edit request while the export renders");
  assert.ok(screen.getByRole("region", { name: "Export job" }), "export still tracked");
  assert.match(
    screen.getByRole("region", { name: "Activity and exports" }).textContent ?? "",
    /Export in progress/,
  );
});

test("no split runs while a caption change is being saved", async () => {
  const live = liveWorkspace();
  const original = globalThis.fetch;
  const pending: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    pending.push(String(input));
    // The caption request never settles while the test runs (it aborts on unmount).
    return new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      ),
    );
  }) as typeof fetch;
  try {
    renderLive(live);
    await timelineRegion();
    fireEvent.click(screen.getByRole("button", { name: "Add word-synchronized captions" }));
    // The caller-specific undo check is a background read, not a caption save.
    const saves = () => pending.filter((path) => !path.endsWith("/captions/undo-target"));
    await waitFor(() => assert.equal(saves().length, 1));
    assert.match(saves()[0]!, /\/captions\/sources\//);
    playheadIntoClip();
    clipButton().focus();
    fireEvent.keyDown(clipButton(), { key: "s", code: "KeyS" });
    fireEvent.keyDown(document.body, { key: "s", code: "KeyS" });
    await waitFor(() => assert.ok(announced(/caption change is being saved/)));
    assert.equal(
      (screen.getByRole("button", { name: "Split at playhead" }) as HTMLButtonElement).disabled,
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(live.edits.length, 0, "no split request during the caption save");
    assert.equal(screen.queryByText("Conflict — saved version changed"), null);
  } finally {
    cleanup();
    globalThis.fetch = original;
  }
});

for (const timelineChanged of [false, true]) {
  const scenario = timelineChanged ? "a stale timeline" : "a stale receipt";
  test(`caption undo conflict from ${scenario} only blocks edits when the timeline changed`, async () => {
    const saved = fixture();
    saved.timeline.captionsV1 = [
      {
        id: CLIP,
        assetId: MEDIA,
        sourceSha256: "d".repeat(64),
        style: initialCaptionStyle(saved),
        evidence: { kind: "media-analysis", documentSha256: "e".repeat(64), version: "1.1.0" },
        blocks: [],
      },
    ];
    const updated = structuredClone(saved);
    updated.stateSha256 = "b".repeat(64);
    updated.timeline.captionsV1![0]!.style.highlight = "#00ff00";
    const timelinePath = `/api/projects/${PROJECT}/editor/${TIMELINE}`;
    const original = globalThis.fetch;
    const writes: string[] = [];
    let serverSha = (timelineChanged ? updated : saved).stateSha256;
    let targetReads = 0,
      timelineReads = 0;
    globalThis.fetch = async (input, init) => {
      const path = String(input);
      if (path === `${timelinePath}/captions/history`) throw new Error("Undo never uses history.");
      if (path === `${timelinePath}/captions/undo-target`) {
        targetReads += 1;
        // The first answer offers the caller's own command; the re-check after 409 has none.
        return Response.json({
          ok: true,
          data:
            targetReads === 1
              ? { stateSha256: saved.stateSha256, commandId: CLIP }
              : { stateSha256: serverSha, commandId: null },
        });
      }
      if (path === timelinePath && init?.method !== "POST") {
        timelineReads += 1;
        const current = timelineChanged ? updated : saved;
        return Response.json({ ok: true, data: current });
      }
      writes.push(path);
      const body = JSON.parse(String(init?.body));
      assert.equal(body.stateSha256, saved.stateSha256);
      if (path.endsWith("/undo")) {
        return Response.json(
          { ok: false, status: 409, message: proxyError.EDITOR_CONFLICT },
          { status: 409 },
        );
      }
      assert.equal(path, `${timelinePath}/captions/${CLIP}/style`);
      assert.equal(body.style.highlight, "#00ff00");
      serverSha = updated.stateSha256;
      return Response.json({ ok: true, data: updated });
    };
    try {
      renderLive(liveWorkspace({ reads: [saved] }));
      const timeline = await timelineRegion();
      const captions = within(screen.getByRole("region", { name: "Word-synchronized captions" }));
      const style = captions.getByRole<HTMLButtonElement>("button", {
        name: "Update caption style",
      });
      const undo = captions.getByRole<HTMLButtonElement>("button", {
        name: "Undo last caption edit",
      });
      await waitFor(() => assert.equal(undo.getAttribute("aria-disabled"), null));
      undo.focus();
      fireEvent.click(undo);
      const alert = await captions.findByRole("alert");
      assert.equal(document.activeElement, undo);
      assert.equal(timeline.getAttribute("data-timeline-sha256"), saved.stateSha256);
      assert.deepEqual(writes, [`${timelinePath}/captions/${CLIP}/undo`]);
      assert.equal(style.getAttribute("aria-disabled"), "true");
      // The race re-reads both the Timeline and the caller's eligibility; no retry is sent.
      await waitFor(() => assert.equal(targetReads, 2));
      assert.equal(timelineReads, 1);
      assert.equal(undo.getAttribute("aria-disabled"), "true");
      if (timelineChanged) {
        assert.ok(screen.getByRole("button", { name: "Review saved version" }));
        assert.ok(screen.getByRole("button", { name: "Reload saved timeline" }));
      } else {
        assert.equal(alert.textContent, "This caption edit can no longer be undone.");
        assert.ok(!screen.queryByRole("button", { name: "Review saved version" }));
        await captions.findByText(
          "You have no caption edit to undo here. Undo works on your own latest caption edit until another change is saved.",
        );
        fireEvent.change(captions.getByLabelText("Highlight hex value"), {
          target: { value: "#00ff00" },
        });
        assert.equal(style.getAttribute("aria-disabled"), null);
        fireEvent.click(style);
        await waitFor(() =>
          assert.equal(timeline.getAttribute("data-timeline-sha256"), updated.stateSha256),
        );
      }
    } finally {
      cleanup();
      globalThis.fetch = original;
    }
  });
}

function captionedFixture() {
  const saved = fixture();
  saved.timeline.captionsV1 = [
    {
      id: CLIP,
      assetId: MEDIA,
      sourceSha256: "d".repeat(64),
      style: initialCaptionStyle(saved),
      evidence: { kind: "media-analysis", documentSha256: "e".repeat(64), version: "1.1.0" },
      blocks: [],
    },
  ];
  return saved;
}

test("caption Undo uses the caller's eligible command, never the newest shared history entry", async () => {
  const saved = captionedFixture();
  const undone = structuredClone(saved);
  undone.stateSha256 = "b".repeat(64);
  const OWN = "018f6b6e-7c3a-7000-8000-00000000000a";
  const timelinePath = `/api/projects/${PROJECT}/editor/${TIMELINE}`;
  const original = globalThis.fetch;
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  let serverSha = saved.stateSha256;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path === `${timelinePath}/captions/history`) {
      // Another editor's newer command heads the shared history.
      return Response.json({ ok: true, data: [{ id: CLIP, status: "committed" }] });
    }
    if (path === `${timelinePath}/captions/undo-target`) {
      return Response.json({
        ok: true,
        data: { stateSha256: serverSha, commandId: serverSha === saved.stateSha256 ? OWN : null },
      });
    }
    writes.push({ path, body: JSON.parse(String(init?.body)) });
    serverSha = undone.stateSha256;
    return Response.json({ ok: true, data: undone });
  };
  try {
    renderLive(liveWorkspace({ reads: [saved] }));
    const timeline = await timelineRegion();
    const captions = within(screen.getByRole("region", { name: "Word-synchronized captions" }));
    const undo = captions.getByRole<HTMLButtonElement>("button", {
      name: "Undo last caption edit",
    });
    await waitFor(() => assert.equal(undo.getAttribute("aria-disabled"), null));
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() =>
      assert.equal(timeline.getAttribute("data-timeline-sha256"), undone.stateSha256),
    );
    assert.deepEqual(writes, [
      { path: `${timelinePath}/captions/${OWN}/undo`, body: { stateSha256: saved.stateSha256 } },
    ]);
    // The visible notice is the lasting copy; the status announcer speaks it once with the count.
    await captions.findByText("Caption edit undone.", { selector: "bdi" });
    assert.match(captions.getByRole("status").textContent ?? "", /^Caption edit undone\. /);
    // Eligibility is re-read for the new revision: nothing of the caller's is left to undo.
    const reason = await captions.findByText(
      "You have no caption edit to undo here. Undo works on your own latest caption edit until another change is saved.",
    );
    assert.equal(undo.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement, undo);
    assert.ok(undo.getAttribute("aria-describedby")?.split(" ").includes(reason.id));
  } finally {
    cleanup();
    globalThis.fetch = original;
  }
});

for (const language of ["en", "ar"] as const) {
  test(`caption Undo explains why it is unavailable in ${language}`, async () => {
    const saved = captionedFixture();
    const timelinePath = `/api/projects/${PROJECT}/editor/${TIMELINE}`;
    const original = globalThis.fetch;
    const answers: unknown[] = [
      { ok: true, data: { stateSha256: saved.stateSha256, commandId: null } },
    ];
    let reads = 0;
    globalThis.fetch = async (input) => {
      const path = String(input);
      assert.equal(path, `${timelinePath}/captions/undo-target`, "no caption write is sent");
      reads += 1;
      return Response.json(answers.shift() ?? { ok: false, status: 502, message: "failed" });
    };
    const copy =
      language === "en"
        ? {
            region: "Word-synchronized captions",
            undo: "Undo last caption edit",
            none: "You have no caption edit to undo here. Undo works on your own latest caption edit until another change is saved.",
          }
        : {
            region: "ترجمة متزامنة مع الكلمات",
            undo: "التراجع عن آخر تعديل للترجمة",
            none: "ليس لديك تعديل ترجمة يمكن التراجع عنه هنا. يعمل التراجع على أحدث تعديل ترجمة أجريته أنت، إلى أن يُحفظ تغيير آخر.",
          };
    try {
      const live = liveWorkspace({ reads: [saved] });
      render(
        <PreferencesProvider language={language}>
          <WorkspaceProvider capabilities={live.workspace}>
            <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
          </WorkspaceProvider>
        </PreferencesProvider>,
      );
      const region = await screen.findByRole("region", { name: copy.region });
      const captions = within(region);
      const undo = captions.getByRole<HTMLButtonElement>("button", { name: copy.undo });
      assert.equal(undo.getAttribute("aria-disabled"), "true");
      const reason = await captions.findByText(copy.none);
      assert.equal(reason.getAttribute("dir"), "auto");
      assert.ok(undo.getAttribute("aria-describedby")?.split(" ").includes(reason.id));
      fireEvent.click(undo);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(reads, 1);
      assert.equal(live.edits.length, 0);
    } finally {
      cleanup();
      globalThis.fetch = original;
    }
  });
}

test("clip context menu opens from the keyboard and explains unavailable actions", async () => {
  renderLive(liveWorkspace());
  await timelineRegion();
  const clip = clipButton();
  clip.focus();
  fireEvent.keyDown(clip, { key: "F10", shiftKey: true });
  const menu = await screen.findByRole("menu", { name: "Actions for Clip 1" });
  const items = within(menu).getAllByRole("menuitem");
  assert.deepEqual(
    items.map((item) => item.textContent?.replace(/\s+/g, " ").trim()),
    [
      "Split at playheadS",
      "Set trim start to playhead[",
      "Set trim end to playhead]",
      "Duplicate clipCtrl+D",
      "Delete clipDelete",
    ],
  );
  const duplicate = within(menu).getByRole("menuitem", { name: /Duplicate clip/ });
  assert.equal(duplicate.getAttribute("aria-disabled"), "true");
  assert.equal(
    duplicate.getAttribute("aria-description"),
    "The live editor has no command for this yet.",
  );
  // The reason is visible text in the menu, not only an accessible description.
  const reasons = menu.querySelectorAll("[data-unavailable-reason]");
  assert.equal(reasons.length, 2);
  assert.equal(reasons[0]!.textContent, "The live editor has no command for this yet.");
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => assert.ok(screen.queryByRole("menu") === null));
  assert.equal(document.activeElement, clip);
});

test("compact resources overlay returns focus to its tool-rail trigger on Escape", async () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === "(min-width: 48rem)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  try {
    renderLive(liveWorkspace());
    await timelineRegion();
    await waitFor(() =>
      assert.equal(screen.getByRole("main").getAttribute("data-layout"), "compact"),
    );
    const rail = screen.getByRole("toolbar", { name: "Editing tools" });
    const trigger = within(rail).getByRole("button", { name: /Media/ });
    fireEvent.click(trigger);
    const overlay = await screen.findByRole("complementary", { name: "Resources" });
    const inside = overlay.querySelector<HTMLElement>("button, [tabindex]")!;
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    await waitFor(() =>
      assert.ok(screen.queryByRole("complementary", { name: "Resources" }) === null),
    );
    assert.equal(document.activeElement, trigger);
  } finally {
    cleanup();
    window.matchMedia = original;
  }
});

test("the selected clip's actions open from the timeline toolbar, for clips too narrow for …", async () => {
  renderLive(liveWorkspace());
  await timelineRegion();
  const tools = screen.getByRole("toolbar", { name: "Timeline tools" });
  const trigger = within(tools).getByRole("button", { name: "Clip actions" });
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "Actions for Clip 1" });
  assert.equal(document.activeElement, within(menu).getAllByRole("menuitem")[0]);
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => assert.ok(screen.queryByRole("menu") === null));
  assert.equal(document.activeElement, trigger);
});

test("unavailable Undo and Redo stay focusable and show their reason in a tooltip", async () => {
  renderLive(liveWorkspace());
  await timelineRegion();
  const bar = screen.getByRole("region", { name: "Project bar" });
  const undo = within(bar).getByRole("button", { name: "Undo" });
  assert.equal(undo.getAttribute("aria-disabled"), "true");
  assert.equal(undo.hasAttribute("disabled"), false, "focusable");
  undo.focus();
  const tip = await within(bar).findByRole("tooltip");
  assert.match(tip.textContent ?? "", /Undo is not available|Caption edits have their own undo/);
  assert.equal(undo.getAttribute("aria-describedby"), tip.id);
  fireEvent.keyDown(undo, { key: "Escape" });
  await waitFor(() => assert.equal(tip.hidden, true));
});

for (const dismiss of ["Escape", "Close"] as const) {
  test(`closing export with ${dismiss} keeps timeline edits blocked until admission settles`, async () => {
    let finish!: (result: ApiResult<EditorRender>) => void;
    const live = liveWorkspace({
      startRender: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    renderLive(live);
    await timelineRegion();
    fireEvent.click(screen.getByRole("button", { name: "Render saved timeline" }));
    const dialog = screen.getByRole("dialog", { name: "Export video" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start render" }));
    assert.equal(typeof finish, "function");
    if (dismiss === "Escape") fireEvent(dialog, new Event("cancel", { cancelable: true }));
    else
      fireEvent.click(within(dialog.querySelector("form")!).getByRole("button", { name: "Close" }));
    assert.equal(dialog.hasAttribute("open"), false);

    const apply = screen.getByRole<HTMLButtonElement>("button", { name: "Apply trim" });
    assert.equal(apply.disabled, true);
    fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
    fireEvent.click(apply);
    fireEvent.keyDown(document.body, { key: "s" });
    assert.equal(live.edits.length, 0);

    await act(async () => finish({ ok: false, status: 500, message: "Render unavailable" }));
    assert.equal(apply.disabled, false);
    fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
    fireEvent.click(apply);
    await waitFor(() => assert.equal(live.edits.length, 1));
    assert.equal(live.edits[0]?.operation, "trim");
  });
}

test("a stale-hash conflict keeps the draft, blocks edits and offers review and reload", async () => {
  const live = liveWorkspace({
    edit: () => ({ ok: false, status: 409, message: "The timeline changed." }),
    reads: [fixture(), fixture("c"), fixture("c")],
  });
  renderLive(live);
  await timelineRegion();
  fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply trim" }));
  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /saved timeline changed.*nothing\s+was overwritten/s);
  assert.equal(field("Trim end (timeline seconds)").value, "1.5");
  assert.equal(
    (screen.getByRole("button", { name: "Apply trim" }) as HTMLButtonElement).disabled,
    true,
  );
  assert.ok(screen.getByText("Conflict — saved version changed"));
  fireEvent.click(within(alert).getByRole("button", { name: "Review saved version" }));
  await waitFor(() => assert.ok(within(alert).getByText("Saved version now")));
  assert.match(alert.textContent ?? "", /state c{8}/);
  assert.equal(live.edits.length, 1, "review never writes");
  fireEvent.click(within(alert).getByRole("button", { name: "Reload saved timeline" }));
  await waitFor(() =>
    assert.equal(
      document.querySelector("[data-timeline-sha256]")?.getAttribute("data-timeline-sha256"),
      "c".repeat(64),
    ),
  );
  assert.equal(document.querySelector('[role="alert"]'), null);
  assert.equal(live.reads.length, 3);
});

test("live AI tab starts a run without a prompt and has no demo link unless the demo is enabled", async () => {
  const admissions: AgentRunAdmission[] = [];
  renderLive(
    liveWorkspace({
      startRun: async (_project, admission) => {
        admissions.push(admission);
        return { ok: false, status: 409, message: "AGENT_RUN_CONFLICT" };
      },
    }),
  );
  await timelineRegion();
  const copy = messagesFor("en").liveRuns;
  fireEvent.click(screen.getByRole("tab", { name: "AI assistant" }));
  const panel = screen.getByRole("tabpanel", { name: "AI assistant" });
  assert.ok(within(panel).getByText(copy.assistant.plannerTitle));
  assert.equal(within(panel).queryByRole("textbox", { name: "Instruction" }), null);
  const start = within(panel).getByRole<HTMLButtonElement>("button", { name: copy.start });

  // QA-413-1: the run is bound to the timeline on screen and its saved state.
  fireEvent.change(within(panel).getByRole("combobox", { name: copy.target.platform }), {
    target: { value: "reels" },
  });
  fireEvent.change(within(panel).getByRole("textbox", { name: copy.target.seconds }), {
    target: { value: "30" },
  });
  fireEvent.click(within(panel).getByRole("checkbox", { name: copy.target.broll }));
  // An unsaved trim would be lost on the page of the run.
  const { value } = field("Trim end (timeline seconds)");
  fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
  assert.equal(start.disabled, true);
  fireEvent.change(field("Trim end (timeline seconds)"), { target: { value } });
  assert.equal(start.disabled, false);
  fireEvent.click(start);
  await within(panel).findByRole("alert");
  assert.deepEqual(
    admissions.map((admission) => admission.source),
    [
      {
        timelineId: TIMELINE,
        stateSha256: "a".repeat(64),
        target: { platform: "reels", durationUs: "30000000", broll: true },
      },
    ],
  );
  assert.equal(within(panel).queryByRole("link"), null, "no link to a demo that would 404");
  assert.equal(within(panel).queryByRole("button", { name: "Plan edit" }), null);
  assert.equal(within(panel).queryByText(/Simulated/), null);
  cleanup();

  // With the server-enabled demo, the editor route provides the demo entry.
  render(
    <DemoLinkProvider href="/demo">
      <WorkspaceProvider capabilities={liveWorkspace().workspace}>
        <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
      </WorkspaceProvider>
    </DemoLinkProvider>,
  );
  await timelineRegion();
  fireEvent.click(screen.getByRole("tab", { name: "AI assistant" }));
  assert.equal(
    within(screen.getByRole("tabpanel", { name: "AI assistant" }))
      .getByRole("link", { name: "Explore AI editing in the demo workspace" })
      .getAttribute("href"),
    "/demo",
  );
});

test("demo assistant plan waits for approval, applies, highlights and undoes", async () => {
  const scenario = demoScenarioSummaries()[0]!;
  const demo = createDemoWorkspace(scenario.scenarioId, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
  });
  assert.ok(demo);
  try {
    render(
      <WorkspaceProvider capabilities={demo}>
        <DemoEditor scenario={scenario} />
      </WorkspaceProvider>,
    );
    const region = await timelineRegion();
    const original = region.getAttribute("data-timeline-sha256");
    assert.ok(original);
    fireEvent.click(screen.getByRole("tab", { name: "AI assistant" }));
    const panel = screen.getByRole("tabpanel", { name: "AI assistant" });
    fireEvent.click(within(panel).getByRole("button", { name: "Plan edit" }));
    const approve = await within(panel).findByRole(
      "button",
      { name: "Approve plan" },
      { timeout: 4000 },
    );
    assert.ok(within(panel).getByText("Needs approval"));
    // QA-UII1-4: each plan line is run content in its own direction-isolated span.
    const conversation = within(panel).getByRole("list", { name: "Conversation" });
    const lines = conversation.querySelectorAll("ul > li");
    assert.ok(lines.length > 0);
    for (const line of lines)
      assert.equal(line.querySelector(":scope > bdi")?.getAttribute("dir"), "auto");
    assert.equal(region.getAttribute("data-timeline-sha256"), original, "nothing applied yet");
    fireEvent.click(approve);
    const undo = await within(panel).findByRole(
      "button",
      { name: "Undo AI changes" },
      { timeout: 4000 },
    );
    await waitFor(() =>
      assert.notEqual(
        screen.getByRole("region", { name: "Timeline" }).getAttribute("data-timeline-sha256"),
        original,
      ),
    );
    const changed = document.querySelector("[data-clip-id]")!;
    assert.match(changed.getAttribute("aria-label") ?? "", /changed by the assistant/);
    assert.ok(within(panel).getByText("Applied changes (simulated)"));
    fireEvent.click(undo);
    await waitFor(() =>
      assert.equal(
        screen.getByRole("region", { name: "Timeline" }).getAttribute("data-timeline-sha256"),
        original,
      ),
    );
    assert.doesNotMatch(
      document.querySelector("[data-clip-id]")!.getAttribute("aria-label") ?? "",
      /changed by the assistant/,
    );
  } finally {
    demo.dispose();
  }
});

for (const language of ["en", "ar"] as const)
  test(`${language}: the assistant sends the platform and the length of its fields`, async () => {
    const scenario = demoScenarioSummaries()[0]!,
      demo = createDemoWorkspace(scenario.scenarioId, {
        stepMs: 1,
        storage: null,
        mediaIndexedDB: new IDBFactory(),
      }),
      copy = messagesFor(language).liveRuns.target;
    assert.ok(demo);
    const asked: AgentPromptRequest[] = [],
      agent = {
        ...demo.agent,
        startFromPrompt: (...args: Parameters<typeof demo.agent.startFromPrompt>) => {
          asked.push(args[1]);
          return demo.agent.startFromPrompt(...args);
        },
      };
    try {
      render(
        <PreferencesProvider language={language}>
          <WorkspaceProvider capabilities={{ ...demo, agent }}>
            <DemoEditor scenario={scenario} />
          </WorkspaceProvider>
        </PreferencesProvider>,
      );
      fireEvent.click(
        await screen.findByRole("tab", { name: editorCopyFor(language)("AI assistant") }),
      );
      const seconds = await screen.findByRole("textbox", { name: copy.seconds }),
        send = () =>
          fireEvent.click(
            screen.getByRole("button", { name: editorCopyFor(language)("Plan edit") }),
          );
      await waitFor(() =>
        assert.equal(
          screen.getByRole<HTMLButtonElement>("button", {
            name: editorCopyFor(language)("Plan edit"),
          }).disabled,
          false,
        ),
      );
      // The fields start with the video that the sample instruction asks for.
      const platform = screen.getByRole<HTMLSelectElement>("combobox", { name: copy.platform });
      assert.deepEqual([platform.value, (seconds as HTMLInputElement).value], ["reels", "45"]);
      // The sample run adds nothing from the library, so the form does not offer it.
      assert.equal(screen.queryByRole("combobox", { name: copy.music }), null);
      assert.equal(screen.queryByRole("checkbox", { name: copy.broll }), null);
      fireEvent.change(seconds, { target: { value: "٦١" } });
      fireEvent.change(platform, { target: { value: "tiktok" } });
      send();
      assert.equal(asked.length, 0);
      assert.equal(document.activeElement, seconds);
      // The instruction still says 45 seconds. It fills no empty field.
      fireEvent.change(seconds, { target: { value: "" } });
      send();
      assert.equal(asked.length, 0);
      assert.equal(screen.getByText(copy.secondsMissing).getAttribute("role"), "alert");
      fireEvent.change(seconds, { target: { value: "٤٥" } });
      send();
      await waitFor(() => assert.equal(asked.length, 1));
      assert.deepEqual(asked[0]!.brief, {
        platform: "tiktok",
        aspectRatio: "9:16",
        durationSeconds: 45,
      });
    } finally {
      cleanup();
      demo.dispose();
    }
  });

test("demo activity drawer lists the simulated render once it exists", async () => {
  const scenario = demoScenarioSummaries()[0]!;
  const demo = createDemoWorkspace(scenario.scenarioId, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
  });
  assert.ok(demo);
  try {
    render(
      <WorkspaceProvider capabilities={demo}>
        <DemoEditor scenario={scenario} />
      </WorkspaceProvider>,
    );
    await timelineRegion();
    const drawer = screen.getByRole("region", { name: "Activity and exports" });
    // The scenario has archived sample runs; the drawer lists only this session's activity.
    const runs = await demo.history.listRuns(scenario.projectId);
    assert.ok(runs.kind === "success" && runs.data.runs.some((run) => run.archived));
    assert.ok(within(drawer).getByText("No activity in this sample workspace yet."));
    await startRender(drawer);
    const list = await within(drawer).findByRole(
      "list",
      { name: "Recent activity" },
      { timeout: 4000 },
    );
    // The job poll (first read after 500 ms) and the history list settle independently.
    await waitFor(
      () => {
        assert.match(list.textContent ?? "", /Render \(simulated\) · Completed/);
        assert.doesNotMatch(list.textContent ?? "", /Plan \(simulated\)/);
        const job = within(drawer).getByRole("region", { name: "Export job" });
        assert.equal(within(job).getAllByRole("status")[0]!.textContent, "Completed");
        assert.match(drawer.textContent ?? "", /No active jobs/);
      },
      { timeout: 4000 },
    );
  } finally {
    demo.dispose();
  }
});

test("demo clip actions without a prepared result are disabled with the demo reason", async () => {
  const scenario = demoScenarioSummaries()[0]!;
  const demo = createDemoWorkspace(scenario.scenarioId, {
    stepMs: 1,
    storage: null,
    mediaIndexedDB: new IDBFactory(),
  });
  assert.ok(demo);
  try {
    render(
      <WorkspaceProvider capabilities={demo}>
        <DemoEditor scenario={scenario} />
      </WorkspaceProvider>,
    );
    await timelineRegion();
    const clip = document.querySelector<HTMLButtonElement>("[data-clip-id]")!;
    fireEvent.contextMenu(clip, { clientX: 20, clientY: 20 });
    const menu = await screen.findByRole("menu");
    const remove = within(menu).getByRole("menuitem", { name: /Delete clip/ });
    assert.equal(remove.getAttribute("aria-disabled"), "true");
    assert.equal(
      remove.getAttribute("aria-description"),
      "This sample has no prepared result for that edit.",
    );
    assert.ok(screen.getByText("Demo · simulated"));
  } finally {
    demo.dispose();
  }
});

test("an unsaved trim draft blocks the export dialog and sends no render (QA-Q8)", async () => {
  const live = liveWorkspace();
  let renders = 0;
  const render0 = live.workspace.editor.render;
  live.workspace.editor.render = (async (...args: Parameters<EditorApi["render"]>) => {
    renders += 1;
    return render0(...args);
  }) as EditorApi["render"];
  renderLive(live);
  await timelineRegion();
  fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Render saved timeline" }));
  const dialog = await screen.findByRole("dialog", { name: "Export video" });
  assert.ok(within(dialog).getByText("Save your timeline changes before starting a render."));
  const start = within(dialog).getByRole("button", { name: "Start render" }) as HTMLButtonElement;
  assert.equal(start.disabled || start.getAttribute("aria-disabled") === "true", true);
  fireEvent.click(start);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(renders, 0, "no render request with an unsaved draft");
});

test("the project bar Export opens the dialog; a completed export opens and downloads", async () => {
  const live = liveWorkspace();
  live.workspace.editor.job = (async () => ({
    ok: true,
    data: { jobId: MEDIA, status: "Completed", attempt: 0, updatedAt: "2" },
  })) as EditorApi["job"];
  live.workspace.editor.render = (async () => ({
    ok: true,
    data: { jobId: MEDIA, status: "Completed", attempt: 0, updatedAt: "2" },
  })) as EditorApi["render"];
  renderLive(live);
  await timelineRegion();
  const bar = screen.getByRole("region", { name: "Project bar" });
  fireEvent.click(within(bar).getByRole("button", { name: "Export" }));
  const dialog = await screen.findByRole("dialog", { name: "Export video" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Start render" }));
  const job = await screen.findByRole("region", { name: "Export job" });
  assert.equal(job.getAttribute("data-export-job-id"), MEDIA);
  const open = await within(job).findByRole("button", { name: "Open export" });
  fireEvent.click(open);
  const download = await within(job).findByRole("link", { name: "Download MP4" });
  assert.equal(download.getAttribute("href"), "d");
});

test("a completed export remains downloadable and identifies the earlier saved state after an edit", async () => {
  const completed = async () => ({
    ok: true as const,
    data: { jobId: MEDIA, status: "Completed" as const, attempt: 0, updatedAt: "2" },
  });
  const live = liveWorkspace({ startRender: completed });
  live.workspace.editor.job = completed;
  renderLive(live);
  await timelineRegion();
  await startRender();
  const job = await screen.findByRole("region", { name: "Export job" });
  const earlier = "This export was rendered from an earlier saved version of the timeline.";
  assert.equal(within(job).queryByText(earlier, { selector: "p:not(.sr-only)" }), null);
  fireEvent.click(within(job).getByRole("button", { name: "Open export" }));
  const download = await within(job).findByRole("link", { name: "Download MP4" });
  fireEvent.change(field("Trim end (timeline seconds)"), { target: { value: "1.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply trim" }));
  await within(job).findByText(earlier, { selector: "p:not(.sr-only)" });
  assert.equal(live.edits.length, 1);
  assert.equal(job.getAttribute("data-export-job-id"), MEDIA);
  assert.equal(download.getAttribute("href"), "d");
  assert.equal(within(job).getByRole("link", { name: "Download MP4" }), download);
});

test("Arabic editor copy reaches the transport, timeline, inspector and source content", async () => {
  const live = liveWorkspace();
  render(
    <PreferencesProvider language="ar">
      <WorkspaceProvider capabilities={live.workspace}>
        <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
      </WorkspaceProvider>
    </PreferencesProvider>,
  );
  const timeline = await screen.findByRole("region", { name: "الخط الزمني" });
  assert.equal(timeline.querySelector("[data-time-direction]")?.getAttribute("dir"), "ltr");
  assert.ok(screen.getByRole("button", { name: "الإطار السابق" }));
  assert.ok(screen.getByRole("button", { name: "تطبيق القصّ" }));
  assert.ok(screen.getByRole("group", { name: "مسار الفيديو" }));
  const title = await screen.findByRole("heading", { level: 1, name: "Launch interview" });
  assert.equal(title.querySelector("bdi")?.getAttribute("lang"), "en");
  fireEvent.click(within(timeline).getByRole("button", { name: "إجراءات المقطع" }));
  const menu = await screen.findByRole("menu", { name: "إجراءات مقطع 1" });
  assert.ok(within(menu).getByText("مقطع 1", { selector: "[aria-hidden=true]" }));
  assert.ok(screen.getByText("يبقى المقطع في موضعه بعد التعديل، ولا تتحرك المقاطع التالية."));
  assert.ok(within(menu).getAllByRole("menuitem").length > 0);
});

test("inside a workspace the editor leaves ? to the global shortcut and its preference", async () => {
  const live = liveWorkspace();
  renderLive(live);
  await timelineRegion();
  // The global controls (mounted in the project bar under the Next.js router) own "?" and its
  // on/off preference; the editor neither opens its own dialog nor consumes the key.
  const event = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(screen.queryByRole("dialog", { name: "Keyboard shortcuts" }), null);
  // The timeline toolbar button still opens the editor's full list.
  fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
  assert.ok(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
});

test("caption commands name their disabled reason as visible text and description", async () => {
  const live = liveWorkspace();
  renderLive(live);
  await timelineRegion();
  await startRender();
  await screen.findByRole("region", { name: "Export job" });
  const captions = screen.getByRole("region", { name: "Word-synchronized captions" });
  for (const name of [
    "Add word-synchronized captions",
    "Update caption style",
    "Undo last caption edit",
  ]) {
    const button = within(captions).getByRole("button", { name }) as HTMLButtonElement;
    assert.equal(button.getAttribute("aria-disabled"), "true", name);
    const reason = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    assert.match(reason?.textContent ?? "", /An export is rendering/, name);
  }
});

test("the Timeline landmark appears only after timeline creation is saved", async () => {
  const live = liveWorkspace();
  const creation = deferred<ApiResult<EditorTimeline>>();
  let creating = false;
  live.workspace.editor.create = (projectId, mediaId) => {
    assert.equal(projectId, PROJECT);
    assert.equal(mediaId, MEDIA);
    creating = true;
    return creation.promise;
  };
  render(
    <WorkspaceProvider capabilities={live.workspace}>
      <ManualEditor projectId={PROJECT} mediaId={MEDIA} />
    </WorkspaceProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Create timeline from video" }));
  assert.equal(creating, true);
  assert.ok(screen.getByRole("heading", { name: "Timeline" }));
  const region = { name: /Timeline/i };
  // Check that the placeholder exposes no timeline-named landmark.
  assert.deepEqual(
    screen.queryAllByRole("region", region).map((node) => node.getAttribute("aria-label")),
    [],
  );

  const stored = fixture();
  await act(async () => creation.resolve({ ok: true, data: stored }));
  const timeline = await screen.findByRole("region", { name: "Timeline" });
  assert.equal(timeline.getAttribute("data-timeline-id"), TIMELINE);
  assert.equal(timeline.getAttribute("data-timeline-sha256"), stored.stateSha256);
});

test("a viewer sees why Create timeline from video is disabled", async () => {
  const live = liveWorkspace();
  live.workspace.projects.listProjects = (async () => ({
    ok: true,
    data: [{ id: PROJECT, name: "Launch interview", role: "viewer" }],
  })) as never;
  render(
    <WorkspaceProvider capabilities={live.workspace}>
      <ManualEditor projectId={PROJECT} mediaId={MEDIA} />
    </WorkspaceProvider>,
  );
  const create = await screen.findByRole("button", { name: "Create timeline from video" });
  await waitFor(() => assert.ok(create.getAttribute("aria-describedby")));
  const reason = document.getElementById(create.getAttribute("aria-describedby")!);
  assert.equal(reason?.textContent, "You have view access only. Editing is disabled.");
});

test("a project name with bidi controls is displayed cleaned and isolated", async () => {
  const live = liveWorkspace();
  live.workspace.projects.listProjects = (async () => ({
    ok: true,
    data: [{ id: PROJECT, name: "\u202Eevil\u202C name", role: "owner" }],
  })) as never;
  renderLive(live);
  await timelineRegion();
  const bar = screen.getByRole("region", { name: "Project bar" });
  const crumb = await within(bar).findByText("evil name");
  assert.equal(crumb.tagName, "BDI");
  assert.equal(crumb.getAttribute("dir"), "auto");
});

for (const language of ["en", "ar"] as const) {
  test(`timeline load renders every capability reason and the demo ID refusal in ${language}`, async () => {
    const copy = language === "en" ? capabilityEnglish : capabilityArabic;
    for (const [reason, expected] of Object.entries(copy)) {
      const live = liveWorkspace({
        read: async () => ({ ok: false, status: 501, message: reason }),
      });
      render(
        <PreferencesProvider language={language}>
          <WorkspaceProvider capabilities={live.workspace}>
            <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
          </WorkspaceProvider>
        </PreferencesProvider>,
      );
      const alert = await screen.findByRole("alert");
      await within(alert).findByText(expected);
      assert.ok(!alert.textContent?.includes(reason), alert.textContent ?? "Empty alert");
      cleanup();
    }
    const live = liveWorkspace({
      read: async () => {
        throw new Error("Refused demo IDs must never reach the transport");
      },
    });
    render(
      <PreferencesProvider language={language}>
        <WorkspaceProvider capabilities={live.workspace}>
          <ManualEditor projectId={PROJECT} initialTimelineId="demo_timeline_x" />
        </WorkspaceProvider>
      </PreferencesProvider>,
    );
    await screen.findByText(
      language === "en" ? "This item is not available." : "هذا العنصر غير متاح.",
    );
    assert.doesNotMatch(screen.getByRole("alert").textContent ?? "", /DEMO_ID_REFUSAL/);
    assert.deepEqual(live.reads, []);
  });

  test(`editor proxy responses and unknown codes use safe catalogue copy in ${language}`, async () => {
    const generic = [
      "The editing request could not be completed. Try again.",
      "تعذّر إكمال طلب التحرير. حاول مجددًا.",
    ] as const;
    const expected = [
      [
        400,
        proxyError.EDITOR_INVALID_EDIT,
        "The edit is outside the selected clip or has invalid parameters.",
        "يقع التعديل خارج المقطع المحدد أو يتضمن قيمًا غير صالحة.",
      ],
      [
        401,
        proxyError.EDITOR_ACCESS,
        "This project or export is not available to you.",
        "هذا المشروع أو التصدير غير متاح لك.",
      ],
      [
        403,
        proxyError.EDITOR_ACCESS,
        "This project or export is not available to you.",
        "هذا المشروع أو التصدير غير متاح لك.",
      ],
      [
        404,
        proxyError.EDITOR_ACCESS,
        "This project or export is not available to you.",
        "هذا المشروع أو التصدير غير متاح لك.",
      ],
      [
        409,
        proxyError.EDITOR_CONFLICT,
        "The timeline changed or this operation is not available. Reload the timeline.",
        "تغيّر الخط الزمني أو أن هذا الإجراء غير متاح. أعد تحميل الخط الزمني.",
      ],
      [500, proxyError.EDITOR_REQUEST_FAILED, ...generic],
      [
        503,
        proxyError.EDITOR_RENDER_UNAVAILABLE,
        "Rendering is not configured or a required service is unavailable.",
        "لم تُضبط خدمة التصيير أو أن إحدى الخدمات المطلوبة غير متاحة.",
      ],
      [418, proxyError.EDITOR_REQUEST_FAILED, ...generic],
    ] as const;
    const previous = process.env.API_BASE_URL;
    process.env.API_BASE_URL = "http://api.test";
    try {
      const request = () => new Request("http://web.test", { method: "GET" });
      const failures: { body: ApiResult<EditorTimeline>; text: string }[] = await Promise.all(
        expected.map(async ([status, code, en, ar]) => {
          const response = await proxyEditor(request(), PROJECT, [TIMELINE], async () =>
            Response.json({ message: "Private upstream sentence" }, { status }),
          );
          assert.equal(response.status, status);
          const body = (await response.json()) as ApiResult<EditorTimeline>;
          assert.deepEqual(body, { ok: false, status, message: code });
          return { body, text: language === "en" ? en : ar };
        }),
      );
      const localFailures = [
        [
          await proxyEditor(request(), "bad-identity", [TIMELINE]),
          400,
          proxyError.EDITOR_INVALID_PROJECT,
          "Invalid project identity.",
          "معرّف المشروع غير صالح.",
        ],
        [
          await proxyEditor(request(), PROJECT, ["unsupported"]),
          400,
          proxyError.EDITOR_INVALID_OPERATION,
          "Invalid editing operation.",
          "عملية التحرير غير صالحة.",
        ],
        [
          await proxyEditor(new Request("http://web.test", { method: "POST" }), PROJECT, [
            TIMELINE,
            "trim",
          ]),
          415,
          proxyError.EDITOR_EXPECTS_JSON,
          "Send JSON editing parameters.",
          "أرسل معلمات التحرير بتنسيق JSON.",
        ],
      ] as const;
      for (const [response, status, code, en, ar] of localFailures) {
        assert.equal(response.status, status);
        const body = (await response.json()) as ApiResult<EditorTimeline>;
        assert.deepEqual(body, { ok: false, status, message: code });
        failures.push({ body, text: language === "en" ? en : ar });
      }
      failures.push({
        body: { ok: false, status: 418, message: "FUTURE_PROXY_CODE" },
        text: generic[language === "en" ? 0 : 1],
      });
      failures.push({
        body: { ok: false, status: 500, message: "Private upstream sentence" },
        text: generic[language === "en" ? 0 : 1],
      });
      for (const { body, text } of failures) {
        const live = liveWorkspace({ read: async () => body });
        render(
          <PreferencesProvider language={language}>
            <WorkspaceProvider capabilities={live.workspace}>
              <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
            </WorkspaceProvider>
          </PreferencesProvider>,
        );
        const alert = await screen.findByRole("alert");
        await within(alert).findByText(text);
        if (!body.ok) assert.ok(!alert.textContent?.includes(body.message));
        cleanup();
      }
    } finally {
      if (previous === undefined) delete process.env.API_BASE_URL;
      else process.env.API_BASE_URL = previous;
    }
  });
}
