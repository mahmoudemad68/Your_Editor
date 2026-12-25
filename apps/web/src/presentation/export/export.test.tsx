import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobEvent } from "@editagent/schemas";
import type { WorkspaceCapabilities } from "../../contracts/capabilities";
import { AVAILABLE, success, unavailableCapability } from "../../contracts/capability-outcome";
import type { ExportsPort, RenderRequest } from "../../contracts/exports-port";
import type { WorkspaceMode } from "../../contracts/workspace-mode";
import type { EditorRender, EditorTimeline } from "../../editor-contract";
import type { JobEventStream } from "../../job-contract";
import { WorkspaceProvider } from "../workspace/workspace-provider";
import { ExportFlow } from "./export-flow";
import { RenderActivity } from "./render-activity";
import type { ExportBlocker } from "./export-model";
import { exportCopy, exportDate } from "./export-copy";

afterEach(cleanup);

const PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const TIMELINE = "018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f";
const JOB = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const SECOND = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";

const live: WorkspaceMode = {
  kind: "live",
  provenance: { kind: "live-service", simulated: false },
};
const demo: WorkspaceMode = {
  kind: "demo",
  label: "Demo data — simulated operations",
  scenarioId: "test",
  provenance: {
    kind: "synthetic-fixture",
    simulated: true,
    fixtureId: "test",
    fixtureVersion: "1",
    author: "EditAgent",
    license: "CC0",
    note: "Test fixture",
  },
};
const snapshot = (status: EditorRender["status"], id = JOB, updatedAt = "100"): EditorRender => ({
  jobId: id,
  status,
  attempt: status === "Queued" ? 0 : 1,
  updatedAt,
});

function timeline(projectId = PROJECT, timelineId = TIMELINE): EditorTimeline {
  return {
    stateSha256: "a".repeat(64),
    timeline: {
      projectId,
      id: timelineId,
      composition: {
        width: 1080,
        height: 1920,
        durationUs: "45000000",
        frameRate: { numerator: "30", denominator: "1" },
      },
      tracks: [],
    },
  };
}

function fixture(mode = live, overrides: Partial<ExportsPort> = {}) {
  let listener: Parameters<JobEventStream["subscribe"]>[1] | undefined;
  let job = snapshot("Queued");
  const requests: RenderRequest[] = [];
  const stream: JobEventStream = {
    subscribe: (_projectId, next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  const exports: ExportsPort = {
    availability: {
      startRender: AVAILABLE,
      validateOutput: unavailableCapability("NO_WEB_ROUTE", ""),
    },
    startRender: async (_projectId, request) => {
      requests.push(request);
      return success(job);
    },
    readRender: async () => success(job),
    cancelRender: async () => success(job),
    readResult: async () =>
      success({
        kind: "signed-output",
        previewUrl: "https://example.invalid/preview",
        downloadUrl: "https://example.invalid/download",
        expiresInSeconds: 60,
      }),
    validateOutput: async () => ({ kind: "unavailable", reason: "NO_WEB_ROUTE", message: "" }),
    ...overrides,
  };
  const capabilities = { mode, exports, jobEvents: stream } as WorkspaceCapabilities;
  return {
    capabilities,
    requests,
    snapshot: (next: EditorRender) => {
      job = next;
    },
    event: (event: JobEvent) => act(async () => listener?.event(event)),
  };
}

function flow({
  mode = live,
  f = fixture(mode),
  blockers,
  stored = mode.kind === "demo" ? timeline("demo_project_test", "demo_timeline_test") : timeline(),
  projectId = stored.timeline.projectId,
}: {
  mode?: WorkspaceMode;
  f?: ReturnType<typeof fixture>;
  blockers?: readonly ExportBlocker[];
  stored?: EditorTimeline;
  projectId?: string;
} = {}) {
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <ExportFlow
        projectId={projectId}
        projectName="Test project"
        timeline={stored}
        canRender
        blockers={blockers}
      />
    </WorkspaceProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: mode.kind === "demo" ? "Export video" : "Render saved timeline",
    }),
  );
  return { ...f, dialog: screen.getByRole("dialog", { name: "Export video" }) };
}

function reported(percentage: number, sequence: number): JobEvent {
  return {
    schemaVersion: 1,
    eventId: `${JOB}:${sequence}`,
    occurredAt: "2026-12-10T12:00:00.000Z",
    jobId: JOB,
    projectId: PROJECT,
    jobType: "render.remotion",
    attempt: 1,
    sequence,
    kind: "progress",
    percentage,
    stage: "mix",
  };
}

test("live supplies only the saved source settings and reports unsupported options", () => {
  const { dialog } = flow();
  const view = within(dialog);
  assert.ok(view.getByText("Source settings"));
  assert.ok(view.getByText("1080 × 1920"));
  assert.ok(view.getByText("MP4 · H.264"));
  assert.doesNotMatch(dialog.textContent!, /AAC/);
  assert.match(dialog.textContent!, /caption sidecars are unavailable/);
  assert.equal(view.queryByRole("combobox"), null);
});

for (const [locale, untitled] of [
  ["en", "Untitled project"],
  ["ar", "مشروع بلا اسم"],
] as const) {
  for (const [kind, name, expected] of [
    ["bidi controls", "Reel \u2069\u202eمشروع", "Reel مشروع"],
    ["invisible-only", "\u200b\u2060", untitled],
  ] as const) {
    test(`export dialog and receipt isolate a project name with ${kind} in ${locale}`, async () => {
      const f = fixture();
      const completed = snapshot("Completed");
      f.snapshot(completed);
      const copy = exportCopy(locale);
      render(
        <WorkspaceProvider capabilities={f.capabilities}>
          <ExportFlow
            projectId={PROJECT}
            projectName={name}
            timeline={timeline()}
            canRender
            locale={locale}
          />
          <RenderActivity
            projectId={PROJECT}
            projectName={name}
            jobId={JOB}
            initialJob={completed}
            timeline={timeline()}
            locale={locale}
          />
        </WorkspaceProvider>,
      );
      await screen.findByRole("heading", { name: copy.ready });
      const receipt = screen.getByRole("region", {
        name: locale === "en" ? "Export job" : copy.activity,
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Render saved timeline" : copy.exportVideo,
        }),
      );
      const dialog = screen.getByRole("dialog", { name: copy.exportVideo });
      for (const container of [dialog, receipt]) {
        const title = within(container).getByText(expected);
        assert.equal(title.tagName, "BDI");
        assert.equal(title.getAttribute("dir"), "auto");
        assert.equal(title.textContent, expected);
      }
    });
  }
}

test("demo settings adjust the simulated summary and submit only the B2 request fields", async () => {
  const f = fixture(demo);
  f.snapshot(snapshot("Queued", "demo_job_1"));
  const { dialog } = flow({ mode: demo, f });
  const view = within(dialog);
  assert.ok(view.getByText("Demo data — simulated operations"));
  fireEvent.change(view.getByRole("combobox", { name: "Preset" }), {
    target: { value: "preview" },
  });
  fireEvent.change(view.getByRole("combobox", { name: "Aspect ratio" }), {
    target: { value: "1:1" },
  });
  fireEvent.change(view.getByRole("combobox", { name: "Captions" }), { target: { value: "vtt" } });
  assert.ok(view.getByText("540 × 540"));
  assert.ok(view.getByText("MP4 · H.264 / AAC"));
  fireEvent.click(view.getByRole("button", { name: "Render sample MP4" }));
  await screen.findByRole("heading", { name: "Render queued" });
  assert.deepEqual(Object.keys(f.requests[0]!).sort(), ["requestId", "stateSha256", "timelineId"]);
  assert.match(f.requests[0]!.requestId, /^demo_req_/);
});

test("unsaved, missing media, and stale timelines block submission", () => {
  const { dialog, requests } = flow({ blockers: ["unsaved", "missingMedia", "conflict"] });
  const view = within(dialog);
  assert.match(dialog.textContent!, /Save your timeline changes/);
  assert.match(dialog.textContent!, /timeline sources are missing/);
  assert.match(dialog.textContent!, /saved timeline changed/);
  const submit = view.getByRole("button", { name: "Start render" });
  assert.equal(submit.hasAttribute("disabled"), true);
  fireEvent.submit(submit.closest("form")!);
  assert.equal(requests.length, 0);
});

test("live blocks sample identity before invoking the export port", () => {
  const { dialog, requests } = flow({
    stored: timeline("demo_project_test", "demo_timeline_test"),
  });
  const submit = within(dialog).getByRole("button", { name: "Start render" });
  assert.equal(submit.hasAttribute("disabled"), true);
  fireEvent.submit(submit.closest("form")!);
  assert.equal(requests.length, 0);
});

test("a backend conflict keeps the dialog open and prevents repeated stale admission", async () => {
  const f = fixture(live, {
    startRender: async () => ({ kind: "conflict", message: "conflicting snapshot" }),
  });
  const { dialog } = flow({ f });
  const submit = within(dialog).getByRole("button", { name: "Start render" });
  fireEvent.click(submit);
  await within(dialog).findByText(
    "The saved timeline changed. Reload it in the editor and review your changes.",
  );
  assert.equal(submit.hasAttribute("disabled"), true);
});

test("determinate progress requires a report from this job and attempt", async () => {
  const f = fixture();
  f.snapshot(snapshot("Running"));
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <RenderActivity projectId={PROJECT} projectName="Test project" jobId={JOB} />
    </WorkspaceProvider>,
  );
  await screen.findByRole("heading", { name: "Rendering video" });
  assert.equal(screen.getByRole("progressbar").hasAttribute("value"), false);
  await f.event({ ...reported(99, 5), jobId: SECOND });
  await f.event({ ...reported(99, 6), attempt: 2 });
  assert.equal(screen.getByRole("progressbar").hasAttribute("value"), false);
  await f.event(reported(64, 7));
  await f.event(reported(30, 6));
  assert.equal(screen.getByRole("progressbar").getAttribute("value"), "64");
  assert.ok(screen.getByText("Calculating…"));
});

test("confirmation, cancellation requested, and server-confirmed cancellation are distinct", async () => {
  let finish!: (value: ReturnType<typeof success<EditorRender>>) => void;
  const f = fixture(live, {
    cancelRender: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <RenderActivity projectId={PROJECT} projectName="Test project" jobId={JOB} canCancel />
    </WorkspaceProvider>,
  );
  await screen.findByRole("heading", { name: "Render queued" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel render" }));
  const dialog = await screen.findByRole("dialog", { name: "Cancel this render?" });
  assert.equal(finish, undefined);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel render" }));
  assert.ok(await screen.findByRole("heading", { name: "Cancellation requested" }));
  assert.equal(screen.queryByText("The renderer confirmed cancellation."), null);
  const cancelled = snapshot("Cancelled", JOB, "101");
  f.snapshot(cancelled);
  await act(async () => finish(success(cancelled)));
  assert.ok(await screen.findByRole("heading", { name: "Render cancelled" }));
  assert.ok(screen.getByText("The renderer confirmed cancellation."));
});

test("failed render retry admits a new job with a new idempotency key", async () => {
  const f = fixture();
  f.snapshot(snapshot("Failed"));
  flow({ f });
  fireEvent.click(screen.getByRole("button", { name: "Start render" }));
  await screen.findByRole("heading", { name: "Render failed" });
  assert.match(screen.getByText(/did not provide a detailed reason/).textContent!, /failed/);
  f.snapshot(snapshot("Queued", SECOND, "102"));
  fireEvent.click(screen.getByRole("button", { name: "Retry render" }));
  fireEvent.click(screen.getByRole("button", { name: "Start render" }));
  await screen.findByRole("heading", { name: "Render queued" });
  assert.equal(f.requests.length, 2);
  assert.notEqual(f.requests[0]?.requestId, f.requests[1]?.requestId);
  assert.equal(
    screen.getByRole("region", { name: "Export job" }).getAttribute("data-export-job-id"),
    SECOND,
  );
});

for (const [failureReason, locale, text] of [
  ["render_output_duration_invalid", "en", /not as long as the saved timeline/],
  ["render_output_loudness_invalid", "ar", /كان مستوى صوت ملف MP4 خارج النطاق المسموح/],
  ["render_output_music_level_invalid", "en", /music stayed too loud under the speech/],
  ["render_output_music_level_invalid", "ar", /بقيت الموسيقى عالية جدًا تحت الكلام/],
  ["render_text_glyphs_missing", "en", /a character that no available font can draw/],
  ["render_text_glyphs_missing", "ar", /حرفًا لا يتوفر في أي خط متاح/],
  ["render_failed", "en", /reported a processing failure/],
  [null, "en", /did not provide a detailed reason/],
  ["future_code", "en", /did not provide a detailed reason/],
] as const) {
  test(`failed render explains ${failureReason ?? "a missing reason"} in ${locale}`, async () => {
    const f = fixture();
    f.snapshot({ ...snapshot("Failed"), failureReason } as EditorRender);
    render(
      <WorkspaceProvider capabilities={f.capabilities}>
        <RenderActivity
          projectId={PROJECT}
          projectName="Test project"
          jobId={JOB}
          locale={locale}
        />
      </WorkspaceProvider>,
    );
    assert.ok(await screen.findByText(text));
    assert.doesNotMatch(document.body.textContent ?? "", /render_|future_code/);
  });
}

test("completed receipt acquires and refreshes the authorized download link", async () => {
  let count = 0;
  const f = fixture(live, {
    readResult: async (_projectId, id) => {
      assert.equal(id, JOB);
      count++;
      return success({
        kind: "signed-output",
        downloadUrl: `https://example.invalid/download-${count}`,
        previewUrl: `https://example.invalid/preview-${count}`,
        expiresInSeconds: 60,
      });
    },
  });
  f.snapshot(snapshot("Completed"));
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <RenderActivity
        projectId={PROJECT}
        projectName="Test project"
        jobId={JOB}
        timeline={timeline()}
      />
    </WorkspaceProvider>,
  );
  await screen.findByRole("heading", { name: "Export ready" });
  assert.equal(screen.queryByRole("link", { name: "Download MP4" }), null);
  fireEvent.click(screen.getByRole("button", { name: "Open export" }));
  const download = await screen.findByRole("link", { name: "Download MP4" });
  assert.equal(download.getAttribute("href"), "https://example.invalid/download-1");
  fireEvent.click(screen.getByRole("button", { name: "Refresh download link" }));
  await act(async () => {});
  assert.equal(download.getAttribute("href"), "https://example.invalid/download-2");
  assert.ok(screen.getByText("Detailed validation is unavailable in Live."));
  // The live API does not report an audio stream, so no audio codec is claimed.
  assert.ok(screen.getByText("Video codec"));
  assert.equal(screen.queryByText("Audio codec"), null);
  assert.doesNotMatch(document.body.textContent!, /AAC/);
});

test("the export dialog focuses the primary action, or Cancel when submission is blocked", () => {
  const ready = flow();
  assert.equal(
    ready.dialog.ownerDocument.activeElement,
    within(ready.dialog).getByRole("button", { name: "Start render" }),
  );
  cleanup();
  const blocked = flow({ blockers: ["missingMedia"] });
  assert.equal(
    blocked.dialog.ownerDocument.activeElement,
    within(blocked.dialog).getByRole("button", { name: "Cancel" }),
  );
});

test("a failed start request is titled as a request failure, not a validation block", async () => {
  const f = fixture(live, {
    startRender: async () => ({ kind: "error", message: "Upstream failed.", retryable: true }),
  });
  const { dialog } = flow({ f });
  fireEvent.click(within(dialog).getByRole("button", { name: "Start render" }));
  assert.ok(await within(dialog).findByText("Render request failed"));
  assert.equal(within(dialog).queryByText("Export blocked"), null);
});

test("unavailable render status is stated once and claims no output format", async () => {
  const f = fixture(live, {
    readRender: async () => ({ kind: "not-found", message: "" }),
  });
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <RenderActivity projectId={PROJECT} projectName="Test project" jobId={JOB} />
    </WorkspaceProvider>,
  );
  await screen.findByRole("button", { name: "Try again" });
  // Visible once (the heading); the sr-only live region announces the same state.
  const copies = screen.getAllByText("Render status is unavailable.");
  assert.equal(copies.filter((element) => !element.classList.contains("sr-only")).length, 1);
  assert.equal(screen.getByRole("heading").textContent, "Render status is unavailable.");
  assert.equal(screen.queryByText(/MP4/), null);
});

test("progress for a later attempt keeps the confirmed value until the read catches up", async () => {
  const f = fixture();
  f.snapshot(snapshot("Running"));
  render(
    <WorkspaceProvider capabilities={f.capabilities}>
      <RenderActivity projectId={PROJECT} projectName="Test project" jobId={JOB} />
    </WorkspaceProvider>,
  );
  await screen.findByRole("heading", { name: "Rendering video" });
  await f.event(reported(38, 1));
  assert.equal(screen.getByRole("progressbar").getAttribute("value"), "38");
  await f.event({ ...reported(12, 2), attempt: 2 });
  assert.equal(screen.getByRole("progressbar").getAttribute("value"), "38");
  f.snapshot({ ...snapshot("Running", JOB, "101"), attempt: 2 });
  await f.event({
    schemaVersion: 1,
    eventId: `${JOB}:3`,
    occurredAt: "2026-12-10T12:00:01.000Z",
    jobId: JOB,
    projectId: PROJECT,
    jobType: "render.remotion",
    attempt: 2,
    sequence: 3,
    kind: "state",
    status: "Running",
  });
  await act(async () => {});
  assert.equal(screen.getByRole("progressbar").getAttribute("value"), "12");
});

test("simulated timestamps render as absolute fixture time, not relative to now", () => {
  const timestamp = String(Date.UTC(2025, 11, 10, 9, 30));
  const simulated = exportDate(timestamp, "en", true)!;
  assert.equal(simulated.display, simulated.absolute);
  assert.doesNotMatch(simulated.display, /ago/);
  assert.match(simulated.display, /2025/);
  assert.match(exportDate(timestamp, "en", false)!.display, /ago/);
  assert.equal(exportDate("not-a-time", "en", true), null);
});

test("each locale names the video codec and the encoding stage differently (QA-UIB8R-2)", () => {
  for (const locale of ["en", "ar"] as const) {
    const copy = exportCopy(locale);
    assert.notEqual(copy.videoCodec, copy.encoding, locale);
    assert.notEqual(copy.audioCodec, copy.encoding, locale);
  }
});
