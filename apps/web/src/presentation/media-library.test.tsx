import "./dom-setup";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LibraryItem, MediaLibraryApi, MediaPreview } from "../media-library-contract";
import type { JobEvent } from "@editagent/schemas";
import type {
  DerivationJob,
  InspectionJob,
  JobEventStream,
  JobStatusApi,
  MediaJobApi,
} from "../job-contract";
import {
  formatDuration,
  libraryStatus,
  MediaCard,
  MediaLibrary,
  spriteFrame,
} from "./media-library";
import { derivationStopped, mediaReadiness } from "./media/readiness";
import { ProjectJobEventStream } from "./job-event-stream";
import { JOB_SILENCE_MS, MAX_JOB_SILENCE_MS } from "./media/silence";
import { PreferencesProvider } from "./preferences-provider";

const ITEM: LibraryItem = {
  id: "media",
  displayFilename: "clip.mp4",
  kind: "video",
  duration: "65000000",
  inspectionStatus: "completed",
  validationStatus: "validated",
  rejectionCode: null,
  rejectionMessage: null,
  inspectionError: null,
  createdAt: "100",
  previews: { proxy: true, poster: true, sprite: true },
};
const PREVIEW: MediaPreview = {
  expiresInSeconds: 900,
  frameRate: null,
  image: { available: false, url: null },
  proxy: { available: true, url: "https://private.test/proxy.mp4" },
  poster: { available: true, url: "https://private.test/poster.jpg" },
  sprite: {
    available: true,
    url: "https://private.test/sprite.jpg",
    layout: {
      tileWidth: 160,
      tileHeight: 90,
      columns: 3,
      rows: 2,
      timestampsUs: ["1", "2", "3", "4"],
    },
  },
};
const stream: JobEventStream = { subscribe: () => () => {} };
const noDerivation: Pick<MediaJobApi, "derivation" | "retryDerivation"> = {
  derivation: async () => null,
  retryDerivation: async () => {
    throw new Error("not used");
  },
};
/** A stream whose events the test sends itself, to every listener as the real one does. */
function scriptedEvents() {
  const listeners = new Set<Parameters<JobEventStream["subscribe"]>[1]>();
  return {
    publish: (event: JobEvent) => listeners.forEach((listener) => listener.event(event)),
    events: {
      subscribe(_project, listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    } satisfies JobEventStream,
  };
}
function api(items: readonly LibraryItem[] = [ITEM], preview = PREVIEW): MediaLibraryApi {
  return {
    listMedia: async () => ({ ok: true, data: items }),
    getMediaPreview: async () => ({ ok: true, data: preview }),
    getSpeechSlice: async () => assert.fail("the library plays no speech"),
  };
}
/** Runs every read and render that follows without a timer, however slow the machine is. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  });

test("duration uses integer microseconds, including values beyond Number's safe range", () => {
  assert.equal(formatDuration("2000000"), "0:02");
  assert.equal(formatDuration("65000000"), "1:05");
  assert.equal(formatDuration("9007199254740993000000"), "150119987579016:33");
  assert.equal(formatDuration(null), "Duration unavailable");
  assert.equal(formatDuration("-1"), "Duration unavailable");
});

test("empty library and accessible refresh action", async () => {
  cleanup();
  render(<MediaLibrary projectId="project" api={api([])} stream={stream} />);
  await screen.findByText("No media yet. Upload a video to get started.");
  assert.ok(screen.getByRole("region", { name: "Media Library" }));
  assert.ok(screen.getByRole("button", { name: "Refresh library" }));
  cleanup();
});

test("empty library points to the mode's available action in English and Arabic", async () => {
  const cases = [
    { language: "en", demo: true, copy: "Choose “Add sample video” to get started." },
    { language: "ar", demo: true, copy: "اختر «إضافة فيديو تجريبي» للبدء." },
    { language: "en", demo: false, copy: "No media yet. Upload a video to get started." },
    { language: "ar", demo: false, copy: "ارفع فيديو للبدء." },
  ] as const;
  for (const { language, demo, copy } of cases) {
    const view = render(
      <PreferencesProvider language={language}>
        <MediaLibrary projectId="project" api={api([])} stream={stream} dedicated demo={demo} />
      </PreferencesProvider>,
    );
    try {
      await screen.findByText(copy, { exact: true });
    } finally {
      view.unmount();
    }
  }
});

test("processing, validation pending, missing derivatives, and safe failed reasons never request preview objects", async () => {
  cleanup();
  let calls = 0;
  const service = api();
  service.getMediaPreview = async () => {
    calls++;
    return { ok: true, data: PREVIEW };
  };
  for (const item of [
    { ...ITEM, inspectionStatus: "pending" as const },
    { ...ITEM, validationStatus: "pending" as const },
    { ...ITEM, previews: { proxy: true, poster: false, sprite: true } },
    {
      ...ITEM,
      validationStatus: "rejected" as const,
      rejectionMessage: "The file is not recognized media.",
    },
    { ...ITEM, inspectionStatus: "failed" as const, inspectionError: "timeout" },
  ]) {
    render(<MediaCard projectId="project" item={item} api={service} />);
    assert.equal(
      (
        screen.getByRole("button", {
          name: "Play proxy for \u2068clip.mp4\u2069",
        }) as HTMLButtonElement
      ).disabled,
      true,
    );
    assert.ok(screen.getByText(libraryStatus(item), { exact: true }));
    if (item.validationStatus === "rejected")
      assert.ok(screen.getByText("The file is not recognized media."));
    if (item.inspectionStatus === "failed")
      assert.ok(screen.getByText("Inspection failed: timeout"));
    cleanup();
  }
  assert.equal(calls, 0);
});

test("ready thumbnail, duration, touch fallback, and first/middle/last hover cells", async () => {
  cleanup();
  render(<MediaCard projectId="project" item={ITEM} api={api()} />);
  await screen.findByAltText("Thumbnail for \u2068clip.mp4\u2069");
  assert.ok(screen.getByText("1:05"));
  assert.ok(screen.getByText("Ready"));
  const button = screen.getByRole("button", { name: "Play proxy for \u2068clip.mp4\u2069" });
  button.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  fireEvent.pointerMove(button, { pointerType: "touch", clientX: 50 });
  assert.equal(document.querySelector("[data-sprite-sample]"), null);
  for (const [x, expected, left, top] of [
    [0, 0, "0%", "0%"],
    [50, 2, "-200%", "0%"],
    [100, 3, "0%", "-100%"],
  ] as const) {
    fireEvent.pointerMove(button, { pointerType: "mouse", clientX: x });
    const sheet = document.querySelector("[data-sprite-sample]") as HTMLImageElement;
    assert.equal(sheet.dataset.spriteSample, String(expected));
    assert.equal(sheet.style.left, left);
    assert.equal(sheet.style.top, top);
    assert.equal(sheet.src, PREVIEW.sprite.url);
  }
  fireEvent.pointerLeave(button);
  assert.equal(
    (document.querySelector('img[aria-hidden="true"]') as HTMLImageElement).style.display,
    "none",
  );
  cleanup();
});

test("single-cell sprite and clamped endpoints never select unused grid cells", () => {
  const one = { tileWidth: 160, tileHeight: 90, columns: 1, rows: 1, timestampsUs: ["1"] };
  for (const x of [-1, 0, 0.5, 1, 2])
    assert.deepEqual(spriteFrame(x, one), { index: 0, column: 0, row: 0 });
  assert.equal(spriteFrame(1, PREVIEW.sprite.layout!).index, 3);
});

test("player opens on keyboard button activation with fresh signed proxy and retries only once", async () => {
  cleanup();
  let calls = 0;
  const service = api();
  service.getMediaPreview = async () => {
    calls++;
    return {
      ok: true,
      data: {
        ...PREVIEW,
        proxy: { available: true, url: `https://private.test/proxy.mp4?generation=${calls}` },
      },
    };
  };
  render(<MediaCard projectId="project" item={ITEM} api={service} />);
  await screen.findByAltText("Thumbnail for \u2068clip.mp4\u2069");
  assert.equal(document.querySelector("video"), null);
  const button = screen.getByRole("button", { name: "Play proxy for \u2068clip.mp4\u2069" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    assert.equal(
      (screen.getByLabelText("Proxy player for \u2068clip.mp4\u2069") as HTMLVideoElement).src,
      "https://private.test/proxy.mp4?generation=2",
    ),
  );
  let player = screen.getByLabelText("Proxy player for \u2068clip.mp4\u2069");
  assert.equal(player.getAttribute("preload"), "metadata");
  assert.ok(player.hasAttribute("controls"));
  fireEvent.error(player);
  await waitFor(() =>
    assert.equal(
      (screen.getByLabelText("Proxy player for \u2068clip.mp4\u2069") as HTMLVideoElement).src,
      "https://private.test/proxy.mp4?generation=3",
    ),
  );
  player = screen.getByLabelText("Proxy player for \u2068clip.mp4\u2069");
  fireEvent.error(player);
  await screen.findByRole("alert");
  assert.equal(calls, 3);
  fireEvent.click(screen.getByRole("button", { name: "Refresh previews" }));
  await waitFor(() => assert.equal(calls, 4));
  fireEvent.click(screen.getByRole("button", { name: "Close player" }));
  assert.equal(document.querySelector("video"), null);
  cleanup();
});

test("missing poster fallback retries once, then explicit recovery remains possible", async () => {
  cleanup();
  let calls = 0;
  const service = api();
  service.getMediaPreview = async () => {
    calls++;
    return { ok: true, data: PREVIEW };
  };
  render(<MediaCard projectId="project" item={ITEM} api={service} />);
  fireEvent.error(await screen.findByAltText("Thumbnail for \u2068clip.mp4\u2069"));
  await waitFor(() => assert.equal(calls, 2));
  fireEvent.error(await screen.findByAltText("Thumbnail for \u2068clip.mp4\u2069"));
  await screen.findByText("Thumbnail unavailable");
  assert.equal(calls, 2);
  cleanup();
});

test("idle pointer interaction refreshes expired preview URLs", async () => {
  cleanup();
  let calls = 0;
  const service = api();
  service.getMediaPreview = async () => {
    calls++;
    return { ok: true, data: { ...PREVIEW, expiresInSeconds: 1 } };
  };
  render(<MediaCard projectId="project" item={ITEM} api={service} />);
  await screen.findByAltText("Thumbnail for \u2068clip.mp4\u2069");
  fireEvent.pointerEnter(
    screen.getByRole("button", { name: "Play proxy for \u2068clip.mp4\u2069" }),
    {
      pointerType: "mouse",
    },
  );
  await waitFor(() => assert.equal(calls, 2));
  cleanup();
});

test("upload and one Project stream reconcile persisted library states without polling", async () => {
  cleanup();
  let listener: Parameters<JobEventStream["subscribe"]>[1] | undefined;
  let subscriptions = 0,
    reads = 0;
  const service = api([]);
  service.listMedia = async () => ({ ok: true, data: ++reads === 1 ? [] : [ITEM] });
  const source: JobEventStream = {
    subscribe(_project, current) {
      subscriptions++;
      listener = current;
      return () => {};
    },
  };
  const view = render(<MediaLibrary projectId="project" api={service} stream={source} />);
  await screen.findByText("No media yet. Upload a video to get started.");
  view.rerender(
    <MediaLibrary projectId="project" refreshToken={1} api={service} stream={source} />,
  );
  await screen.findByText("Ready");
  assert.equal(subscriptions, 1);
  listener!.reconcile();
  await waitFor(() => assert.equal(reads, 3));
  cleanup();
});

test("500 ready sources mount a bounded window and only sign visible previews, four at a time", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  const callbacks = new Map<Element, () => void>();
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: class {
      private target: Element | undefined;
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        this.target = element;
        callbacks.set(element, () =>
          this.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {
        if (this.target) callbacks.delete(this.target);
      }
    },
  });
  const items = Array.from({ length: 500 }, (_, index) => ({
    ...ITEM,
    id: `m-${index}`,
    displayFilename: `clip-${index}.mp4`,
  }));
  const service = api(items);
  const reads: string[] = [];
  const finish: (() => void)[] = [];
  service.getMediaPreview = async (_project, id) => {
    reads.push(id);
    await new Promise<void>((resolve) => finish.push(resolve));
    return { ok: true, data: PREVIEW };
  };
  try {
    render(<MediaLibrary projectId="project" api={service} stream={stream} dedicated />);
    await screen.findByText("Page 1 of 21");
    assert.equal(screen.getAllByRole("article").length, 24);
    // The cards can render before their effects register the visibility observers.
    await waitFor(() => assert.equal(callbacks.size, 24));
    assert.deepEqual(reads, []);
    const visible = [...callbacks.values()].slice(0, 6);
    await act(async () => visible.forEach((show) => show()));
    assert.deepEqual(
      reads,
      items.slice(0, 4).map((item) => item.id),
    );
    await act(async () => finish.splice(0).forEach((settle) => settle()));
    assert.deepEqual(
      reads,
      items.slice(0, 6).map((item) => item.id),
    );
    await act(async () => finish.splice(0).forEach((settle) => settle()));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 21");
    assert.ok(screen.getByRole("article", { name: "clip-24.mp4" }));
    assert.equal(reads.length, 6);
    fireEvent.change(screen.getByLabelText("Search media"), { target: { value: "clip-499.mp4" } });
    assert.ok(screen.getByRole("article", { name: "clip-499.mp4" }));
    assert.equal(screen.getAllByRole("article").length, 1);
  } finally {
    cleanup();
    if (original) Object.defineProperty(globalThis, "IntersectionObserver", original);
    else Reflect.deleteProperty(globalThis, "IntersectionObserver");
  }
});

test("500 pending sources only read the current inspection window and apply mapped stream events", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const items = Array.from({ length: 500 }, (_, index) => ({
    ...ITEM,
    id: `m-${index}`,
    displayFilename: `clip-${index}.mp4`,
    inspectionStatus: "pending" as const,
  }));
  const reads: string[] = [];
  let inFlight = 0;
  let peak = 0;
  const { publish: notify, events } = scriptedEvents();
  const inspectionJob = (id: string): InspectionJob => ({
    jobId: `job-${id}`,
    jobType: "media.inspect",
    status: "Queued",
    attempt: 1,
    reason: null,
    createdAt: "1",
    updatedAt: "1",
    sequence: 1,
  });
  const service: MediaJobApi = {
    ...noDerivation,
    async snapshot(_project, id) {
      reads.push(id);
      peak = Math.max(peak, ++inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return inspectionJob(id);
    },
    async retry(_project, id) {
      return inspectionJob(id);
    },
  };
  render(
    <MediaLibrary
      projectId="project"
      api={api(items)}
      jobApi={service}
      stream={events}
      dedicated
    />,
  );
  try {
    await settle();
    assert.equal(reads.length, 24);
    assert.equal(peak, 4);
    const event = {
      kind: "state",
      projectId: "project",
      jobId: "job-m-0",
      jobType: "media.inspect",
      schemaVersion: 1,
      eventId: "job-m-0:2",
      sequence: 2,
      attempt: 1,
      occurredAt: "2026-12-11T00:00:00Z",
      status: "Running",
    } as const;
    await act(async () => {
      notify(event);
      for (let index = 0; index < 50; index++)
        notify({ ...event, jobId: `unknown-${index}`, eventId: `unknown-${index}:2` });
    });
    assert.ok(screen.getByText("Probing video streams"));
    // The unknown jobs start a delayed discovery, which finds a job for every source in the window.
    await act(async () => t.mock.timers.tick(500));
    await settle();
    assert.equal(reads.length, 24);
  } finally {
    cleanup();
  }
});

test("an unmatched burst discovers only current-page sources without a job", async (t) => {
  // The back-off compares clock times, so a slow machine must not let real time pass.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const advance = async (ms: number) => {
    await act(async () => t.mock.timers.tick(ms));
    await settle();
  };
  const items = Array.from({ length: 30 }, (_, index) => ({
    ...ITEM,
    id: `m-${index}`,
    displayFilename: `clip-${index}.mp4`,
    inspectionStatus: "pending" as const,
  }));
  const reads: string[] = [];
  const { publish, events } = scriptedEvents();
  let resolveInitial: (() => void) | undefined;
  const makeJob = (id: string, status: InspectionJob["status"]): InspectionJob => ({
    jobId: `job-${id}`,
    jobType: "media.inspect",
    status,
    attempt: 1,
    reason: null,
    createdAt: "1",
    updatedAt: "1",
    sequence: status === "Running" ? 2 : 1,
  });
  const inspection: MediaJobApi = {
    ...noDerivation,
    async snapshot(_project, id) {
      const first = !reads.includes(id);
      reads.push(id);
      if (id === "m-1") return null;
      if (id !== "m-0") return makeJob(id, "Queued");
      if (first) {
        await new Promise<void>((resolve) => {
          resolveInitial = resolve;
        });
        return null;
      }
      return makeJob(id, "Running");
    },
    async retry(_project, id) {
      return makeJob(id, "Queued");
    },
  };
  render(
    <MediaLibrary
      projectId="project"
      api={api(items)}
      jobApi={inspection}
      stream={events}
      dedicated
    />,
  );
  try {
    await settle();
    const card = screen.getByRole("article", { name: "clip-0.mp4" });
    assert.equal(reads.length, 24);
    assert.ok(within(card).getByText("Queued"));
    const event = {
      kind: "progress",
      projectId: "project",
      jobId: "job-m-0",
      jobType: "media.inspect",
      schemaVersion: 1,
      eventId: "job-m-0:2",
      sequence: 2,
      attempt: 1,
      occurredAt: "2026-12-11T00:00:00Z",
      stage: "probing",
      percentage: 25,
    } as const;
    await act(async () => {
      for (let index = 0; index < 12; index++) publish(event);
    });
    await advance(550);
    assert.deepEqual(reads.slice(24), ["m-1"], "discovery waits for the active request");
    resolveInitial!();
    await settle();
    assert.ok(within(card).getByText("Probing video streams"));
    await advance(550);
    assert.deepEqual(reads.slice(24), ["m-1", "m-0"], "a null snapshot schedules no further reads");
    // A steady stream of unknown jobs must not re-read job-less sources each burst (QA-UIB5R-1).
    await act(async () => {
      for (let index = 0; index < 12; index++)
        publish({ ...event, jobId: `job-unknown-${index}`, eventId: `job-unknown-${index}:2` });
    });
    await advance(550);
    assert.deepEqual(reads.slice(24), ["m-1", "m-0"], "job-less sources back off");
  } finally {
    resolveInitial?.();
    cleanup();
  }
});

test("retry keeps focus on the source status, or the filter when the card stops matching", async () => {
  const failed = { ...ITEM, inspectionStatus: "failed", validationStatus: "pending" } as const;
  const job: InspectionJob = {
    jobId: "first-job",
    jobType: "media.inspect",
    status: "Failed",
    attempt: 1,
    reason: "processing_failed",
    createdAt: "1",
    updatedAt: "1",
    sequence: 1,
  };
  const jobs: MediaJobApi = {
    ...noDerivation,
    snapshot: async () => job,
    retry: async () => ({
      ...job,
      jobId: "retry-job",
      status: "Queued",
      createdAt: "2",
      reason: null,
    }),
  };
  for (const filterByFailure of [false, true]) {
    const view = render(
      <MediaLibrary
        projectId="project"
        api={api([failed])}
        stream={stream}
        jobApi={jobs}
        dedicated
        canRetry
      />,
    );
    const button = await screen.findByRole("button", { name: "Retry inspection" });
    const filter = screen.getByLabelText("Status");
    if (filterByFailure) fireEvent.change(filter, { target: { value: "failed" } });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => assert.ok(!screen.queryByRole("button", { name: "Retry inspection" })));
    if (filterByFailure)
      assert.ok(document.activeElement === filter, "The status filter has focus");
    else assert.equal(document.activeElement?.textContent, "Queued");
    view.unmount();
  }
});

test("the card drops the old inspection error once a retry is accepted", async () => {
  const failed = {
    ...ITEM,
    inspectionStatus: "failed",
    inspectionError: "Old failure.",
    validationStatus: "pending",
  } as const;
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
  render(
    <MediaLibrary
      projectId="project"
      api={api([failed])}
      stream={stream}
      jobApi={{
        ...noDerivation,
        snapshot: async () => job,
        retry: async () => ({
          ...job,
          jobId: "new",
          status: "Queued",
          createdAt: "2",
          reason: null,
        }),
      }}
      dedicated
      canRetry
    />,
  );
  try {
    const button = await screen.findByRole("button", { name: "Retry inspection" });
    assert.ok(screen.getByText("Inspection failed: Old failure."));
    fireEvent.click(button);
    await screen.findByText("Waiting for inspection");
    assert.equal(screen.queryByText("Inspection failed: Old failure."), null);
  } finally {
    cleanup();
  }
});

test("library filenames are cleaned in visible text and accessible names", () => {
  const spoof = { ...ITEM, displayFilename: "clip\u2069\u202Egnp.exe" };
  render(<MediaCard projectId="project" item={spoof} api={api()} />);
  try {
    const card = screen.getByRole("article", { name: "clipgnp.exe" });
    assert.doesNotMatch(card.textContent ?? "", /[\u202A-\u202E\u2066-\u2069]/);
    // Only the helper's own isolate pair remains in the accessible name.
    assert.ok(within(card).getByRole("button", { name: "Play proxy for \u2068clipgnp.exe\u2069" }));
  } finally {
    cleanup();
  }
});

test("source reasons and server errors are isolated inside an Arabic layout", async () => {
  const rejected = {
    ...ITEM,
    validationStatus: "rejected",
    rejectionMessage: "This source did not pass validation.",
  } as const;
  render(
    <div lang="ar" dir="rtl">
      <MediaCard projectId="project" item={rejected} api={api()} />
    </div>,
  );
  try {
    const message = screen.getByText("This source did not pass validation.");
    assert.equal(message.tagName, "BDI");
    assert.ok(message.closest('[dir="rtl"]'));
  } finally {
    cleanup();
  }
  const service = api();
  service.listMedia = async () => ({
    ok: false,
    status: 503,
    message: "The media service is unavailable.",
  });
  render(
    <div lang="ar" dir="rtl">
      <MediaLibrary projectId="project" api={service} stream={stream} />
    </div>,
  );
  try {
    const message = await screen.findByText("The media service is unavailable.");
    assert.equal(message.tagName, "BDI");
    assert.ok(message.closest('[dir="rtl"]'));
  } finally {
    cleanup();
  }
});

test("one Arabic media status region announces only changed files by name", async () => {
  const pending: LibraryItem = {
    ...ITEM,
    inspectionStatus: "pending",
    validationStatus: "pending",
    previews: { proxy: false, poster: false, sprite: false },
  };
  const other = { ...pending, id: "other", displayFilename: "other.mp4" };
  let items: readonly LibraryItem[] = [pending, other];
  const media = api(items);
  media.listMedia = async () => ({ ok: true, data: items });
  const view = render(
    <PreferencesProvider language="ar">
      <MediaLibrary projectId="project" api={media} stream={stream} />
    </PreferencesProvider>,
  );
  try {
    const card = await screen.findByRole("article", { name: "clip.mp4" });
    const announcement = screen.getByRole("status", { name: "تحديثات حالة الوسائط" });
    const cardStatus = card.querySelector('[aria-live="off"]');
    assert.ok(cardStatus);
    assert.equal(cardStatus.getAttribute("tabindex"), "-1");
    assert.equal(card.querySelector('[role="status"]'), null);
    assert.equal(announcement.textContent, "");

    items = [ITEM, other];
    const refresh = screen.getByRole("button", { name: "تحديث المكتبة" });
    fireEvent.click(refresh);
    await waitFor(() => assert.equal(announcement.textContent, "clip.mp4: جاهز"));
    assert.equal(announcement.querySelector("bdi")?.getAttribute("lang"), "en");
    const entry = announcement.firstChild;

    // A fresh response with the same data must leave the announcement node alone.
    items = items.map((item) => ({ ...item }));
    await act(async () => fireEvent.click(refresh));
    assert.equal(announcement.firstChild, entry);
    assert.equal(announcement.childElementCount, 1);
  } finally {
    view.unmount();
  }
});

test("a late inspection baseline is silent and batches two real inspection updates", async () => {
  const items = ["one", "two"].map((id) => ({
    ...ITEM,
    id,
    displayFilename: `${id}.mp4`,
    inspectionStatus: "pending" as const,
    validationStatus: "pending" as const,
    previews: { proxy: false, poster: false, sprite: false },
  }));
  const snapshots = new Map<string, (job: InspectionJob) => void>();
  const { publish: notify, events } = scriptedEvents();
  const job = (id: string): InspectionJob => ({
    jobId: `job-${id}`,
    jobType: "media.inspect",
    status: "Running",
    attempt: 1,
    reason: null,
    createdAt: "1",
    updatedAt: "1",
    sequence: 1,
  });
  const jobs: MediaJobApi = {
    ...noDerivation,
    snapshot: (_project, id) => new Promise((resolve) => snapshots.set(id, resolve)),
    retry: async (_project, id) => job(id),
  };
  const myApi = api(items);
  const view = render(
    <PreferencesProvider language="ar">
      <MediaLibrary projectId="first" api={myApi} stream={events} jobApi={jobs} dedicated />
    </PreferencesProvider>,
  );
  try {
    const region = screen.getByRole("status", { name: "تحديثات حالة الوسائط" });
    await screen.findByRole("article", { name: "one.mp4" });
    assert.equal(region.textContent, "");
    await waitFor(() => assert.equal(snapshots.size, 2));
    await act(async () => {
      for (const [id, resolve] of snapshots) resolve(job(id));
    });
    await waitFor(() =>
      assert.equal(
        screen
          .getAllByRole("article")
          .filter((card) => within(card).queryByText("جارٍ الفحص", { exact: true })).length,
        2,
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 125)));
    assert.equal(region.textContent, "");

    await act(async () => {
      for (const { id } of items) {
        notify({
          kind: "state",
          projectId: "first",
          jobId: `job-${id}`,
          jobType: "media.inspect",
          schemaVersion: 1,
          eventId: `job-${id}:2`,
          sequence: 2,
          attempt: 1,
          occurredAt: "2026-12-11T00:00:00Z",
          status: "Failed",
        });
      }
    });
    await waitFor(() =>
      assert.deepEqual(
        Array.from(region.children, (entry) => entry.textContent),
        ["one.mp4: تعذّرت المعالجة", "two.mp4: تعذّرت المعالجة"],
      ),
    );
  } finally {
    view.unmount();
  }
});

const UNPREPARED: LibraryItem = {
  ...ITEM,
  previews: { proxy: false, poster: false, sprite: false },
};
const derivationJob = (change: Partial<DerivationJob> = {}): DerivationJob => ({
  jobId: "derive-1",
  jobType: "media.derive",
  status: "Failed",
  attempt: 3,
  reason: "processing_failed",
  createdAt: "1",
  updatedAt: "2",
  sequence: 6,
  ...change,
});
const noInspection: Pick<MediaJobApi, "snapshot" | "retry"> = {
  snapshot: async () => null,
  retry: async () => {
    throw new Error("not used");
  },
};

test("readiness reports an ended derivation job only while the previews are missing", () => {
  for (const [status, expected] of [
    [undefined, "processing"],
    ["Queued", "processing"],
    ["Running", "processing"],
    ["Retrying", "processing"],
    ["Completed", "processing"],
    ["Failed", "failed"],
    ["Cancelled", "failed"],
  ] as const) {
    const derivation = status && { status };
    assert.equal(mediaReadiness(UNPREPARED, { derivation }), expected, String(status));
    assert.equal(mediaReadiness(ITEM, { derivation }), "ready", String(status));
  }
  // The derivation job says nothing about a source that is still being checked, or was rejected.
  const derivation = { status: "Failed" } as const;
  const pending = {
    ...UNPREPARED,
    inspectionStatus: "pending",
    validationStatus: "pending",
  } as const;
  assert.equal(mediaReadiness(pending, { derivation }), "queued");
  assert.equal(derivationStopped(pending, derivation), false);
  assert.equal(
    derivationStopped({ ...UNPREPARED, validationStatus: "rejected" }, derivation),
    false,
  );
});

for (const [language, text] of [
  [
    "en",
    {
      failed: "Failed",
      reason: "The preview and audio for this video could not be prepared.",
      retry: "Retry preparation",
      retryFailed: "Preview preparation could not be retried.",
      processing: "Preparing preview",
      ready: "Ready",
    },
  ],
  [
    "ar",
    {
      failed: "تعذّرت المعالجة",
      reason: "تعذّر تجهيز المعاينة والصوت لهذا الفيديو.",
      retry: "إعادة التجهيز",
      retryFailed: "تعذّرت إعادة تجهيز المعاينة.",
      processing: "جارٍ إعداد المعاينة",
      ready: "جاهز",
    },
  ],
] as const)
  test(`the library shows a dead preview job as failed and lets an allowed role retry it (${language})`, async () => {
    const { publish, events } = scriptedEvents();
    let item = UNPREPARED;
    let accept = false;
    const retries: string[] = [];
    const reads: string[] = [];
    const view = render(
      <PreferencesProvider language={language}>
        <MediaLibrary
          projectId="project"
          api={{ ...api(), listMedia: async () => ({ ok: true, data: [item] }) }}
          stream={events}
          jobApi={{
            ...noInspection,
            derivation: async (_project, id) => {
              reads.push(id);
              return derivationJob({ status: "Running", reason: null, sequence: 4 });
            },
            retryDerivation: async (_project, id) => {
              retries.push(id);
              if (!accept) throw new Error("refused");
              return derivationJob({
                jobId: "derive-2",
                status: "Queued",
                reason: null,
                createdAt: "3",
                sequence: 1,
              });
            },
          }}
          dedicated
          canRetry
        />
      </PreferencesProvider>,
    );
    const state = (status: "Failed" | "Completed", jobId: string, sequence: number) =>
      act(async () => {
        publish({
          kind: "state",
          projectId: "project",
          jobId,
          jobType: "media.derive",
          schemaVersion: 1,
          eventId: `${jobId}:${sequence}`,
          sequence,
          attempt: 3,
          occurredAt: "2026-12-24T00:00:00Z",
          status,
        });
      });
    try {
      const card = await screen.findByRole("article", { name: "clip.mp4" });
      await waitFor(() => assert.deepEqual(reads, ["media"]));
      assert.ok(within(card).getByText(text.processing));
      assert.equal(within(card).queryByRole("button", { name: text.retry }), null);

      // The final failure arrives as a live event; the media row does not change.
      await state("Failed", "derive-1", 6);
      assert.ok(within(card).getByText(text.failed));
      assert.ok(within(card).getByText(text.reason));
      assert.equal(within(card).queryByText(text.processing), null);

      fireEvent.click(within(card).getByRole("button", { name: text.retry }));
      assert.equal((await screen.findByRole("alert")).textContent, text.retryFailed);
      assert.ok(within(card).getByText(text.failed));

      accept = true;
      const retry = within(card).getByRole("button", { name: text.retry });
      retry.focus();
      fireEvent.click(retry);
      await within(card).findByText(text.processing);
      assert.equal(screen.queryByRole("alert"), null);
      assert.equal(within(card).queryByText(text.reason), null);
      assert.ok(card.contains(document.activeElement), "focus stays on the source");
      assert.deepEqual(retries, ["media", "media"]);

      item = ITEM;
      await state("Completed", "derive-2", 5);
      await within(card).findByText(text.ready);
    } finally {
      view.unmount();
    }
  });

test("someone who may not retry the preparation still sees that it failed", async () => {
  const view = render(
    <MediaLibrary
      projectId="project"
      api={api([UNPREPARED])}
      stream={stream}
      jobApi={{ ...noInspection, ...noDerivation, derivation: async () => derivationJob() }}
      dedicated
    />,
  );
  try {
    await screen.findByText("The preview and audio for this video could not be prepared.");
    assert.equal(screen.queryByRole("button", { name: /^Retry/ }), null);
  } finally {
    view.unmount();
  }
});

test("a late derivation job and its lost final event are found by bounded reads", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const listeners = new Set<Parameters<JobEventStream["subscribe"]>[1]>();
  let job: DerivationJob | null = null;
  let reads = 0;
  const view = render(
    <MediaLibrary
      projectId="project"
      api={api([UNPREPARED, { ...ITEM, id: "ready", displayFilename: "ready.mp4" }])}
      stream={{
        subscribe(_project, listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      }}
      jobApi={{
        ...noInspection,
        ...noDerivation,
        derivation: async (_project, id) => {
          assert.equal(id, "media", "a prepared source needs no job read");
          reads++;
          return job;
        },
      }}
      dedicated
    />,
  );
  const advance = async (ms: number) => {
    await act(async () => t.mock.timers.tick(ms));
    await act(async () => {
      for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    });
  };
  const connection = (change: "interrupted" | "reconcile") =>
    act(async () => listeners.forEach((listener) => listener[change]?.()));
  try {
    await advance(0);
    const card = screen.getByRole("article", { name: "clip.mp4" });
    assert.equal(reads, 1, "no job exists yet");

    await connection("interrupted");
    await advance(30_000);
    assert.equal(reads, 1, "nothing is read while the stream is interrupted");
    await connection("reconcile");
    await advance(250);
    assert.equal(reads, 2, "the reconnect reads once");

    job = derivationJob({ status: "Running", reason: null, sequence: 4 });
    await advance(15_000);
    assert.equal(reads, 3, "the missing job is looked for again");
    assert.ok(within(card).getByText("Preparing preview"));

    job = derivationJob();
    await advance(JOB_SILENCE_MS);
    assert.equal(reads, 4, "a silent active job is read again");
    assert.ok(within(card).getByText("Failed"));
    await advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(reads, 4, "an ended job is not read again");
  } finally {
    view.unmount();
  }
});

const PENDING: LibraryItem = {
  ...ITEM,
  inspectionStatus: "pending",
  validationStatus: "pending",
  previews: { proxy: false, poster: false, sprite: false },
};
const RUNNING: InspectionJob = {
  jobId: "job",
  jobType: "media.inspect",
  status: "Running",
  attempt: 1,
  reason: null,
  createdAt: "1",
  updatedAt: "1",
  sequence: 1,
};
/** The dedicated library over mutable durable state, with a controllable clock and stream. */
function silentLibrary(
  t: TestContext,
  state: {
    item?: LibraryItem;
    job?: InspectionJob;
    snapshot?: JobStatusApi["snapshot"];
    list?: MediaLibraryApi["listMedia"];
  } = {},
  options: { stream?: JobEventStream; connecting?: boolean } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const durable = { item: PENDING, job: RUNNING, ...state };
  const reads = { jobs: 0, rows: 0 };
  const listeners = new Set<Parameters<JobEventStream["subscribe"]>[1]>();
  const media = api();
  media.listMedia = (project, options) => {
    reads.rows++;
    return durable.list?.(project, options) ?? Promise.resolve({ ok: true, data: [durable.item] });
  };
  const view = render(
    <MediaLibrary
      projectId="project"
      api={media}
      jobApi={{
        ...noDerivation,
        snapshot: (project, id, signal) => {
          reads.jobs++;
          return durable.snapshot?.(project, id, signal) ?? Promise.resolve(durable.job);
        },
        retry: async () => durable.job,
      }}
      stream={
        options.stream ?? {
          subscribe(_project, current) {
            listeners.add(current);
            if (options.connecting) current.interrupted?.();
            return () => listeners.delete(current);
          },
        }
      }
      dedicated
    />,
  );
  return {
    durable,
    reads,
    view,
    settle,
    async advance(ms: number) {
      await act(async () => t.mock.timers.tick(ms));
      await settle();
    },
    async connection(change: "interrupted" | "reconcile") {
      await act(async () => {
        for (const current of listeners) current[change]?.();
      });
    },
    async publish(event: Partial<JobEvent>) {
      await act(async () => {
        for (const current of listeners)
          current.event({
            kind: "state",
            projectId: "project",
            jobId: "job",
            jobType: "media.inspect",
            schemaVersion: 1,
            eventId: `job:${event.sequence}`,
            attempt: 1,
            occurredAt: "2026-12-11T00:00:00Z",
            status: "Running",
            ...event,
          } as JobEvent);
      });
    },
  };
}

test("a lost terminal event with an unchanged sequence is recovered and announced once", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    assert.ok(screen.getByText("Probing video streams"));
    assert.equal(library.reads.jobs, 1);
    // The publisher dropped the Failed event before it allocated a sequence number.
    library.durable.job = { ...RUNNING, status: "Failed", reason: "processing_failed" };
    await library.advance(JOB_SILENCE_MS - 1);
    assert.equal(library.reads.jobs, 1);
    await library.advance(1);
    assert.equal(library.reads.jobs, 2);
    assert.ok(within(screen.getByRole("article")).getByText("Failed"));
    library.durable.item = { ...PENDING, inspectionStatus: "failed" };
    await library.advance(JOB_SILENCE_MS * 2);
    await library.advance(100);
    const region = screen.getByRole("status", { name: "Media status updates" });
    assert.equal(region.textContent, "clip.mp4: Failed");
    const entry = region.firstChild;
    const { jobs, rows } = library.reads;
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.deepEqual(library.reads, { jobs, rows }, "a finished source is not read again");
    assert.ok(region.firstChild === entry, "nothing is announced again");
  } finally {
    library.view.unmount();
  }
});

test("a recovered retry reads the durable row again, also after a row read already under way", async (t) => {
  // A failed row is not processing, so only the recovered Job can ask for it.
  const failed = { ...PENDING, inspectionStatus: "failed" } as const;
  const library = silentLibrary(t, { item: failed });
  try {
    await library.settle();
    assert.ok(screen.getByText("Probing video streams"));
    let resolve: (() => void) | undefined;
    library.durable.list = () =>
      new Promise((done) => (resolve = () => done({ ok: true, data: [failed] })));
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.settle();
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.item = ITEM;
    await library.advance(JOB_SILENCE_MS);
    delete library.durable.list;
    resolve!();
    await library.settle();
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    assert.equal(library.reads.rows, 3);
  } finally {
    library.view.unmount();
  }
});

test("a lost preview event is recovered from the durable row", async (t) => {
  const library = silentLibrary(t, {
    item: { ...ITEM, previews: { proxy: false, poster: false, sprite: false } },
  });
  try {
    await library.settle();
    assert.ok(screen.getByText("Preparing preview"));
    library.durable.item = ITEM;
    await library.advance(JOB_SILENCE_MS);
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    assert.equal(library.reads.jobs, 0);
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(library.reads.rows, 2);
  } finally {
    library.view.unmount();
  }
});

test("Job events restart one silence timer, quiet reads back off, and unmount ends them", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    for (let sequence = 2; sequence < 12; sequence++) {
      await library.advance(JOB_SILENCE_MS - 1);
      await library.publish(
        sequence % 2
          ? { sequence }
          : { sequence, kind: "progress", stage: "probing", percentage: 25 },
      );
    }
    assert.equal(library.reads.jobs, 1, "every event restarts the wait");
    library.durable.job = { ...RUNNING, sequence: 11 };
    const region = screen.getByRole("region", { name: "Media Library" });
    const before = region.innerHTML;
    await library.advance(JOB_SILENCE_MS);
    assert.equal(library.reads.jobs, 2);
    await library.advance(JOB_SILENCE_MS * 2 - 1);
    assert.equal(library.reads.jobs, 2);
    await library.advance(1);
    assert.equal(library.reads.jobs, 3);
    for (let read = 0; read < 10; read++) await library.advance(MAX_JOB_SILENCE_MS);
    assert.ok(library.reads.jobs <= 13, "the timers never stack");
    assert.equal(region.innerHTML, before, "quiet reads change nothing a reader could hear");
    library.view.unmount();
    const { jobs, rows } = library.reads;
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.deepEqual(library.reads, { jobs, rows });
  } finally {
    library.view.unmount();
  }
});

test("a late re-read never regresses newer or terminal inspection state", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    let resolve: ((job: InspectionJob) => void) | undefined;
    library.durable.snapshot = () => new Promise((done) => (resolve = done));
    await library.advance(JOB_SILENCE_MS);
    await library.publish({ sequence: 3, status: "Retrying", attempt: 1 });
    resolve!({ ...RUNNING, sequence: 2, updatedAt: "2" });
    await library.settle();
    assert.ok(screen.getByText("Waiting for inspection"), "an older response is ignored");

    await library.advance(JOB_SILENCE_MS);
    await library.publish({ sequence: 5, status: "Failed", reason: "processing_failed" });
    resolve!({ ...RUNNING, sequence: 4, updatedAt: "3" });
    await library.settle();
    // A Running event can be numbered after the terminal state was stored.
    await library.publish({ sequence: 6 });
    assert.ok(within(screen.getByRole("article")).getByText("Failed"));
    const { jobs } = library.reads;
    await library.advance(MAX_JOB_SILENCE_MS * 2);
    assert.equal(library.reads.jobs, jobs);
  } finally {
    library.view.unmount();
  }
});

test("a re-read that never answers times out and the next one recovers", async (t) => {
  const deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  const library = silentLibrary(t);
  try {
    await library.settle();
    const hang = (signal?: AbortSignal) =>
      new Promise<never>((_resolve, reject) =>
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
      );
    library.durable.snapshot = (_project, _id, signal) => hang(signal);
    library.durable.list = (_project, options) => hang(options?.signal);
    await library.advance(JOB_SILENCE_MS);
    assert.deepEqual(library.reads, { jobs: 2, rows: 2 });
    await library.advance(MAX_JOB_SILENCE_MS * 2);
    assert.deepEqual(library.reads, { jobs: 2, rows: 2 }, "an active read is not doubled");
    delete library.durable.snapshot;
    delete library.durable.list;
    library.durable.job = { ...RUNNING, status: "Failed", reason: "processing_failed" };
    for (const deadline of deadlines) deadline.abort();
    await library.settle();
    assert.ok(!screen.queryByRole("alert"));
    await library.advance(JOB_SILENCE_MS * 2);
    assert.ok(within(screen.getByRole("article")).getByText("Failed"));
    assert.ok(library.reads.rows > 2, "the row read is bounded as well");
  } finally {
    library.view.unmount();
  }
});

test("one failed background read is silent, repeated failures alert, and lost access ends reading", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    const message = "The media service is unavailable.";
    library.durable.list = async () => ({ ok: false, status: 503, message });
    library.durable.snapshot = () => Promise.reject(new Error("offline"));
    await library.advance(JOB_SILENCE_MS);
    assert.equal(library.reads.rows, 2);
    assert.ok(!screen.queryByRole("alert"));
    assert.ok(screen.getByText("Probing video streams"), "the last known state stays");
    await library.advance(JOB_SILENCE_MS * 2);
    assert.ok(screen.getByRole("alert"));
    delete library.durable.list;
    await library.advance(JOB_SILENCE_MS * 4);
    assert.ok(!screen.queryByRole("alert"), "the next good read clears it");

    library.durable.list = async () => ({ ok: false, status: 403, message });
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.ok(screen.getByRole("alert"));
    assert.ok(!screen.queryByRole("article"));
    const { jobs, rows } = library.reads;
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.deepEqual(library.reads, { jobs, rows });
  } finally {
    library.view.unmount();
  }
});

test("nothing is read again while the stream is interrupted, and the reconnect reads once", async (t) => {
  // The library joined a stream that was already open, so it heard nothing on subscribing.
  const library = silentLibrary(t);
  try {
    await library.settle();
    await library.advance(JOB_SILENCE_MS - 1);
    assert.deepEqual(library.reads, { jobs: 1, rows: 1 });
    await library.connection("interrupted");
    for (let wait = 0; wait < 4; wait++) await library.advance(MAX_JOB_SILENCE_MS);
    assert.deepEqual(library.reads, { jobs: 1, rows: 1 }, "silence means nothing without a stream");

    await library.connection("reconcile");
    await library.advance(JOB_SILENCE_MS - 1);
    assert.deepEqual(library.reads, { jobs: 2, rows: 2 }, "the reconnect reads each once");

    // Completed while the stream is open, but its event never arrives.
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.item = ITEM;
    await library.advance(JOB_SILENCE_MS);
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    const { jobs, rows } = library.reads;
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.deepEqual(library.reads, { jobs, rows });
  } finally {
    library.view.unmount();
  }
});

test("silence counts from the first open, and a drop before the reconnect read defers it", async (t) => {
  const library = silentLibrary(t, {}, { connecting: true });
  try {
    await library.settle();
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.deepEqual(library.reads, { jobs: 1, rows: 1 });
    await library.connection("reconcile");
    await library.advance(JOB_SILENCE_MS - 1);
    assert.equal(library.reads.jobs, 1, "the first open follows the initial read");
    await library.advance(1);
    assert.equal(library.reads.jobs, 2);

    await library.connection("interrupted");
    await library.connection("reconcile");
    await library.advance(100);
    await library.connection("interrupted");
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.equal(library.reads.jobs, 2);
    await library.connection("reconcile");
    await library.advance(JOB_SILENCE_MS - 1);
    assert.equal(library.reads.jobs, 3);
  } finally {
    library.view.unmount();
  }
});

test("reads slower than the outage never overlap, and the reconnect still reads once", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    const answers: (() => void)[] = [];
    let active = 0;
    let most = 0;
    library.durable.snapshot = () => {
      most = Math.max(most, ++active);
      const job = library.durable.job;
      return new Promise((resolve) =>
        answers.push(() => {
          active--;
          resolve(job);
        }),
      );
    };
    await library.advance(JOB_SILENCE_MS);
    assert.deepEqual(library.reads, { jobs: 2, rows: 2 });
    await library.connection("interrupted");
    library.durable.job = { ...RUNNING, status: "Failed", reason: "processing_failed" };
    await library.connection("reconcile");
    await library.advance(JOB_SILENCE_MS - 1);
    assert.equal(library.reads.jobs, 2, "the read from before the outage is still under way");
    answers.shift()!();
    await library.settle();
    assert.equal(library.reads.jobs, 3, "its answer predates the reconnect, so one read follows");
    await library.advance(JOB_SILENCE_MS * 2);
    assert.equal(library.reads.jobs, 3, "a slow reconciling read is not repeated");
    answers.shift()!();
    await library.settle();
    assert.ok(within(screen.getByRole("article")).getByText("Failed"));
    assert.equal(most, 1);
  } finally {
    library.view.unmount();
  }
});

test("a slow row read is followed neither by silence nor during an outage", async (t) => {
  const library = silentLibrary(t);
  try {
    await library.settle();
    let answer: (() => void) | undefined;
    library.durable.list = () =>
      new Promise((done) => (answer = () => done({ ok: true, data: [PENDING] })));
    await library.connection("interrupted");
    await library.connection("reconcile");
    await library.advance(200);
    await library.advance(JOB_SILENCE_MS * 2);
    answer!();
    await library.settle();
    assert.equal(library.reads.rows, 2, "a slow reconciling read is not repeated");

    // Silence asks for a follow-up to a read under way, then the stream closes.
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.advance(JOB_SILENCE_MS);
    await library.connection("interrupted");
    answer!();
    await library.settle();
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.equal(library.reads.rows, 3);
  } finally {
    library.view.unmount();
  }
});

test("silent reads still queued when the stream closes are left to the reconnect", async (t) => {
  const items = Array.from({ length: 6 }, (_, index) => ({ ...PENDING, id: `source-${index}` }));
  const requested: string[] = [];
  let answers: (() => void)[] | undefined;
  const library = silentLibrary(t, {
    list: async () => ({ ok: true, data: items }),
    snapshot: async (_project, id) => {
      requested.push(id);
      if (answers) await new Promise<void>((resolve) => answers!.push(resolve));
      return { ...RUNNING, jobId: `job-${id}` };
    },
  });
  try {
    await library.settle();
    assert.equal(requested.length, 6);
    answers = [];
    await library.advance(JOB_SILENCE_MS);
    assert.equal(requested.length, 10, "four at a time");
    await library.connection("interrupted");
    const release = answers;
    answers = undefined;
    for (const answer of release) answer();
    await library.settle();
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.equal(requested.length, 10);
    requested.length = 0;
    await library.connection("reconcile");
    await library.advance(JOB_SILENCE_MS - 1);
    assert.deepEqual(
      requested.sort(),
      items.map((item) => item.id),
    );
  } finally {
    library.view.unmount();
  }
});

const FAILED_ROW: LibraryItem = { ...PENDING, inspectionStatus: "failed" };
const unavailable = async () => ({
  ok: false as const,
  status: 503,
  message: "The media service is unavailable.",
});
/** A retried source: the row still shows the earlier failure while the new Job runs. */
async function retriedLibrary(t: TestContext) {
  const library = silentLibrary(t, { item: FAILED_ROW });
  await library.settle();
  assert.ok(screen.getByText("Probing video streams"));
  return library;
}
/** Answers each Job read by hand, with the state from when it was requested. */
function heldSnapshots(library: ReturnType<typeof silentLibrary>) {
  const answers: (() => void)[] = [];
  const held = { active: 0, most: 0, answer: async () => {} };
  library.durable.snapshot = (_project, _id, signal) => {
    held.most = Math.max(held.most, ++held.active);
    const { job } = library.durable;
    return new Promise<InspectionJob>((resolve, reject) => {
      answers.push(() => resolve(job));
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }).finally(() => held.active--);
  };
  held.answer = async () => {
    assert.ok(answers.length, "a Job read is waiting");
    for (const answer of answers.splice(0)) answer();
    await library.settle();
  };
  return held;
}

test("a recovered retry whose row read fails once is read again without an event", async (t) => {
  const library = await retriedLibrary(t);
  try {
    // Completed, but the event is lost and the row read that follows fails.
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.item = ITEM;
    library.durable.list = unavailable;
    await library.advance(JOB_SILENCE_MS);
    assert.deepEqual(library.reads, { jobs: 2, rows: 2 });
    assert.ok(within(screen.getByRole("article")).getByText("Processing"));
    assert.ok(!screen.queryByRole("alert"));
    delete library.durable.list;
    await library.advance(JOB_SILENCE_MS);
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.deepEqual(library.reads, { jobs: 2, rows: 3 }, "an answered row is not read again");
  } finally {
    library.view.unmount();
  }
});

test("an owed row read backs off and ends with access to the project", async (t) => {
  const library = await retriedLibrary(t);
  try {
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.list = unavailable;
    await library.advance(JOB_SILENCE_MS);
    await library.advance(JOB_SILENCE_MS);
    assert.equal(library.reads.rows, 3);
    await library.advance(JOB_SILENCE_MS * 2 - 1);
    assert.equal(library.reads.rows, 3);
    library.durable.list = async () => ({ ...(await unavailable()), status: 403 });
    await library.advance(1);
    assert.equal(library.reads.rows, 4);
    assert.ok(!screen.queryByRole("article"));
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(library.reads.rows, 4);
  } finally {
    library.view.unmount();
  }
});

test("an owed row read outlives an older answer, an outage and a failed reconnect read", async (t) => {
  const library = await retriedLibrary(t);
  try {
    let answer: (() => void) | undefined;
    library.durable.list = () =>
      new Promise((done) => (answer = () => done({ ok: true, data: [FAILED_ROW] })));
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.settle();
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.item = ITEM;
    await library.advance(JOB_SILENCE_MS);
    await library.connection("interrupted");
    // This read began before the Job was found completed, so it settles nothing.
    answer!();
    await library.settle();
    library.durable.list = unavailable;
    for (let wait = 0; wait < 4; wait++) await library.advance(MAX_JOB_SILENCE_MS);
    assert.equal(library.reads.rows, 2, "nothing is read during the outage");
    await library.connection("reconcile");
    await library.advance(200);
    assert.equal(library.reads.rows, 3);
    assert.ok(screen.getByRole("alert"));
    delete library.durable.list;
    await library.advance(JOB_SILENCE_MS);
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    assert.ok(!screen.queryByRole("alert"));
    await library.advance(MAX_JOB_SILENCE_MS * 4);
    assert.equal(library.reads.rows, 4);
  } finally {
    library.view.unmount();
  }
});

test("a reconnect during the previous reconnect's follow-up still reads an ended Job once", async (t) => {
  const ended: InspectionJob = { ...RUNNING, status: "Failed", reason: "processing_failed" };
  const library = silentLibrary(t, { item: FAILED_ROW, job: ended });
  try {
    await library.settle();
    const held = heldSnapshots(library);
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.settle();
    await library.connection("interrupted");
    await library.connection("reconcile");
    await library.advance(300);
    assert.equal(library.reads.jobs, 2);
    await held.answer();
    assert.equal(library.reads.jobs, 3, "the first reconnect's follow-up is under way");

    await library.connection("interrupted");
    // Retried elsewhere during the outage. No timer watches an ended Job.
    library.durable.job = { ...RUNNING, jobId: "job-2", createdAt: "2", updatedAt: "2" };
    await library.connection("reconcile");
    await library.advance(300);
    assert.equal(library.reads.jobs, 3);
    await held.answer();
    assert.equal(library.reads.jobs, 4, "the latest open gets its own read");
    await held.answer();
    assert.ok(screen.getByText("Probing video streams"));
    await library.advance(JOB_SILENCE_MS - 1);
    assert.equal(library.reads.jobs, 4);
    assert.equal(held.most, 1);
  } finally {
    library.view.unmount();
  }
});

test("a follow-up that has not started when the stream closes waits for the next open", async (t) => {
  const ended: InspectionJob = { ...RUNNING, status: "Failed", reason: "processing_failed" };
  const library = silentLibrary(t, { item: FAILED_ROW, job: ended });
  try {
    await library.settle();
    const held = heldSnapshots(library);
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.settle();
    await library.connection("interrupted");
    await library.connection("reconcile");
    await library.advance(300);
    await library.connection("interrupted");
    await held.answer();
    await library.advance(MAX_JOB_SILENCE_MS);
    assert.equal(library.reads.jobs, 2, "nothing is read during the outage");
    library.durable.job = { ...RUNNING, jobId: "job-2", createdAt: "2", updatedAt: "2" };
    await library.connection("reconcile");
    await library.advance(300);
    assert.equal(library.reads.jobs, 3);
    await held.answer();
    assert.ok(screen.getByText("Probing video streams"));
    assert.equal(library.reads.jobs, 3);
    assert.equal(held.most, 1);
  } finally {
    library.view.unmount();
  }
});

test("a reconnect read cut off by a changed window is made in the next one", async (t) => {
  const other: LibraryItem = { ...PENDING, id: "other", displayFilename: "other.mp4" };
  let rows: LibraryItem[] = [FAILED_ROW, other];
  const jobs: Record<string, InspectionJob> = {
    media: { ...RUNNING, status: "Failed", reason: "processing_failed" },
    other: { ...RUNNING, jobId: "job-other" },
  };
  const requested: string[] = [];
  let hold = false;
  const library = silentLibrary(t, {
    list: async () => ({ ok: true, data: rows }),
    snapshot: (_project, id, signal) => {
      requested.push(id);
      const job = jobs[id]!;
      if (!hold) return Promise.resolve(job);
      return new Promise((_resolve, reject) =>
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
      );
    },
  });
  try {
    await library.settle();
    await library.connection("interrupted");
    jobs.media = { ...RUNNING, jobId: "job-2", createdAt: "2", updatedAt: "2" };
    await library.connection("reconcile");
    requested.length = 0;
    hold = true;
    await library.advance(250);
    assert.deepEqual(requested.sort(), ["media", "other"]);
    hold = false;
    requested.length = 0;
    // The other row leaves the window, which ends every read of the old one.
    rows = [FAILED_ROW, { ...ITEM, id: "other", displayFilename: "other.mp4" }];
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await library.settle();
    assert.ok(screen.getByText("Probing video streams"));
    assert.deepEqual(requested, ["media"]);
  } finally {
    library.view.unmount();
  }
});

test("the library waits out a real transport outage and recovers on the reopened stream", async (t) => {
  let online = true;
  let opens = 0;
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ProjectJobEventStream({
    getSnapshot: () => ({ status: "checking" }),
    subscribe: () => () => {},
    authenticatedFetch: async (_url, init) => {
      if (!online) return new Response(null, { status: 503 });
      opens++;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(opened) {
            body = opened;
            init?.signal?.addEventListener("abort", () => opened.error(new Error("aborted")));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const library = silentLibrary(t, {}, { stream });
  try {
    await library.settle();
    await library.advance(250);
    assert.equal(opens, 1);
    const before = { ...library.reads };
    online = false;
    body!.close();
    await library.settle();
    library.durable.job = { ...RUNNING, status: "Completed" };
    library.durable.item = ITEM;
    // Refused attempts back off past the silence window.
    for (let elapsed = 0; elapsed < JOB_SILENCE_MS * 4; elapsed += 250) await library.advance(250);
    assert.deepEqual(library.reads, before);
    online = true;
    for (let elapsed = 0; elapsed < JOB_SILENCE_MS + 500; elapsed += 250)
      await library.advance(250);
    assert.equal(opens, 2);
    assert.ok(within(screen.getByRole("article")).getByText("Ready"));
    assert.equal(library.reads.rows, before.rows + 1);
    assert.ok(library.reads.jobs <= before.jobs + 1);
  } finally {
    library.view.unmount();
  }
});
