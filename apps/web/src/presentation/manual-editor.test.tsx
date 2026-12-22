import "./dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ManualEditor, secondsToUs } from "./manual-editor";
import type { EditorApi } from "./editor-api";
import type { CaptionStyle, EditorTimeline } from "../editor-contract";
import type { ApiResult } from "../project-contract";
import { proxyError } from "../contracts/proxy-errors";
import { CaptionControls } from "./caption-controls";
import { LanguageToggle } from "./language-switcher";
import { PreferencesProvider } from "./preferences-provider";

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const ID = "018f6b6e-7c3a-7000-8000-000000000002";
const CLIP = "018f6b6e-7c3a-7000-8000-000000000003";

test("caption controls request current evidence and persist through fixed routes without client words", async () => {
  const stored = fixture(),
    calls: { url: string; body: Record<string, unknown> | null }[] = [];
  let saved: EditorTimeline | null = null;
  render(
    <CaptionControls
      projectId={PROJECT}
      stored={stored}
      assetId={ID}
      disabled={false}
      onSaved={(value) => {
        saved = value;
      }}
      api={async <T,>(url: string, options?: RequestInit) => {
        const body = options?.body
          ? (JSON.parse(String(options.body)) as Record<string, unknown>)
          : null;
        calls.push({ url, body });
        return {
          ok: true,
          data: (url.includes("/sources/")
            ? { assetId: ID, sourceSha256: "b".repeat(64), analysisSha256: "c".repeat(64) }
            : stored) as T,
        };
      }}
    />,
  );
  try {
    fireEvent.click(screen.getByRole("button", { name: "Add word-synchronized captions" }));
    await waitFor(() => assert.notEqual(saved, null));
    // The caller-specific undo check is a separate read; it never carries a body.
    const reads = calls.filter((call) => call.url.endsWith("/captions/undo-target"));
    assert.ok(reads.every((call) => call.body === null));
    calls.splice(0, calls.length, ...calls.filter((call) => !reads.includes(call)));
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.url.endsWith(`/captions/sources/${ID}`));
    assert.ok(calls[1]!.url.endsWith("/captions"));
    assert.equal(calls[1]!.body!.stateSha256, stored.stateSha256);
    assert.equal((calls[1]!.body!.style as CaptionStyle).fontSize, 25);
    assert.match(
      String(calls[1]!.body!.requestId),
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.equal("words" in calls[1]!.body!, false);
    assert.equal("callerId" in calls[1]!.body!, false);
  } finally {
    cleanup();
  }
});
const fixture = (): EditorTimeline => ({
  stateSha256: "a".repeat(64),
  timeline: {
    id: ID,
    projectId: PROJECT,
    composition: {
      width: 640,
      height: 360,
      durationUs: "2000000",
      frameRate: { numerator: "30", denominator: "1" },
    },
    tracks: [
      {
        id: ID,
        clips: [
          { id: CLIP, sourceId: ID, inPoint: "0", outPoint: "2000000", timelineStartUs: "0" },
        ],
      },
    ],
  },
});

/** Text assistive technology can reach: everything outside `aria-hidden` subtrees. */
function exposedText() {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return copy.textContent ?? "";
}

/** Every non-empty text the caption announcers receive. */
function recordAnnouncements(root: HTMLElement) {
  const said: string[] = [];
  const read = () => {
    for (const region of root.querySelectorAll('[role="status"], [role="alert"]')) {
      const text = region.textContent?.trim() ?? "";
      if (text && said.at(-1) !== text) said.push(text);
    }
  };
  const observer = new MutationObserver(read);
  observer.observe(root, { childList: true, characterData: true, subtree: true });
  return { said, stop: () => observer.disconnect() };
}

const switchToArabic = () =>
  fireEvent.click(screen.getByRole("button", { name: "العربية — تغيير لغة الواجهة" }));
const switchToEnglish = () =>
  fireEvent.click(screen.getByRole("button", { name: "English — change interface language" }));
const restoreEnglish = () => {
  const englishSwitch = screen.queryByRole("button", {
    name: "English — change interface language",
  });
  if (englishSwitch) fireEvent.click(englishSwitch);
};

/** The caller's own caption command, offered by the undo-target check (QA-UIQCI3-2). */
const UNDO_COMMAND = "018f6b6e-7c3a-7000-8000-000000000004";
const undoButton = () =>
  screen.getByRole("button", { name: "Undo last caption edit" }) as HTMLButtonElement;
/** Undo is enabled only once the undo-target check has answered for the revision on screen. */
const untilUndoReady = () =>
  waitFor(() => assert.equal(undoButton().getAttribute("aria-disabled"), null));

/**
 * A caption API in which the caller always holds an eligible undo target for the revision on
 * screen, but every undo loses a race (409) while the timeline stays at that revision. The
 * editor then reports "This caption edit can no longer be undone." each time, so the same
 * error can be produced on demand. Every request is logged.
 */
function staleUndoApi(stored: EditorTimeline, log: { method: string; url: string }[] = []) {
  return async <T,>(url: string, options?: RequestInit): Promise<ApiResult<T>> => {
    log.push({ method: options?.method ?? "GET", url });
    if (url.endsWith("/captions/undo-target"))
      return {
        ok: true,
        data: { stateSha256: stored.stateSha256, commandId: UNDO_COMMAND } as T,
      };
    if (url.endsWith(`/captions/${UNDO_COMMAND}/undo`))
      return { ok: false, status: 409, message: proxyError.EDITOR_CONFLICT };
    if (url.includes("/sources/"))
      return {
        ok: true,
        data: { assetId: ID, sourceSha256: "b".repeat(64), analysisSha256: "c".repeat(64) } as T,
      };
    return { ok: true, data: stored as T };
  };
}

test("caption feedback follows the interface language and clears on the next command", async () => {
  const stored = fixture();
  const englishError = "This caption edit can no longer be undone.";
  const arabicError = "لم يعد من الممكن التراجع عن تعديل الترجمة هذا.";
  const englishNotice = "Source-bound captions saved.";
  const arabicNotice = "حُفظت الترجمة المتزامنة مع المصدر.";
  const log: { method: string; url: string }[] = [];
  // Commands and reads the user caused, apart from the background undo-target check.
  const requests = () =>
    log
      .filter((call) => !call.url.endsWith("/captions/undo-target"))
      .map((call) => `${call.method} ${call.url.slice(call.url.indexOf("/editor/"))}`);
  const checks = () => log.filter((call) => call.url.endsWith("/captions/undo-target")).length;
  const visibleMessage = (text: string) => screen.queryByText(text, { selector: "bdi" });
  render(
    <PreferencesProvider language="en">
      <LanguageToggle />
      <CaptionControls
        projectId={PROJECT}
        stored={stored}
        assetId={ID}
        disabled={false}
        onSaved={() => {}}
        api={staleUndoApi(stored, log)}
      />
    </PreferencesProvider>,
  );
  try {
    await untilUndoReady();
    fireEvent.click(undoButton());
    assert.equal((await screen.findByRole("alert")).textContent, englishError);
    // The race re-checks eligibility; let that settle so the switches below are measured alone.
    await untilUndoReady();
    const settledChecks = checks();
    switchToArabic();
    assert.equal(visibleMessage(arabicError)?.getAttribute("lang"), "ar");
    switchToEnglish();
    assert.equal(visibleMessage(englishError)?.getAttribute("lang"), "en");
    assert.ok(!visibleMessage(arabicError));
    // A language switch sends nothing: only the undo and its timeline re-read were requested.
    assert.deepEqual(requests(), [
      `POST /editor/${ID}/captions/${UNDO_COMMAND}/undo`,
      `GET /editor/${ID}`,
    ]);
    assert.equal(checks(), settledChecks);

    fireEvent.click(screen.getByRole("button", { name: "Add word-synchronized captions" }));
    await waitFor(() =>
      assert.equal(screen.getByRole("status").textContent?.trim(), englishNotice),
    );
    assert.ok(!screen.queryByRole("alert"), "a successful command left the alert");
    assert.ok(!visibleMessage(englishError));
    await untilUndoReady();
    const checksAfterAdd = checks();
    switchToArabic();
    assert.equal(visibleMessage(arabicNotice)?.getAttribute("lang"), "ar");
    switchToEnglish();
    assert.equal(visibleMessage(englishNotice)?.getAttribute("lang"), "en");
    assert.ok(!visibleMessage(arabicNotice));
    assert.equal(requests().length, 4);
    assert.equal(checks(), checksAfterAdd);
  } finally {
    restoreEnglish();
    cleanup();
  }
});

test("caption count and messages stay readable in the interface language and are announced once", async () => {
  // QA-FUQF12-1: the visible caption text is the accessible copy; announcers only speak news.
  const stored = fixture();
  stored.timeline.captionsV1 = [
    {
      id: CLIP,
      assetId: ID,
      sourceSha256: "b".repeat(64),
      style: {
        color: "#eeeeee",
        background: "#111111",
        highlight: "#00ff00",
        outline: "#222222",
        outlinePx: 1,
        shadowPx: 2,
        font: "DejaVu Sans",
        fontSize: 20,
        direction: "ltr",
        preset: "landscape",
        marginPermille: 10,
      },
      evidence: { kind: "media-analysis", documentSha256: "c".repeat(64), version: "1.1.0" },
      blocks: [0, 1, 2].map((index) => {
        const startUs = String(index * 500000),
          endUs = String(index * 500000 + 400000);
        return { startUs, endUs, lines: [[{ text: "Hello", startUs, endUs, confidence: 0.9 }]] };
      }),
    },
  ];
  const english = {
    count: "3 saved caption blocks",
    error: "This caption edit can no longer be undone.",
    notice: "Caption style saved.",
  };
  const arabic = {
    count: "عدد كتل الترجمة المحفوظة: 3",
    error: "لم يعد من الممكن التراجع عن تعديل الترجمة هذا.",
    notice: "حُفظ نمط الترجمة.",
  };
  const readable = (
    copy: typeof english,
    other: typeof english,
    keys: (keyof typeof english)[],
  ) => {
    const text = exposedText();
    for (const key of keys) {
      assert.ok(text.includes(copy[key]), `${copy[key]} is not exposed in: ${text}`);
      assert.ok(!text.includes(other[key]), `${other[key]} is still exposed in: ${text}`);
    }
  };
  const view = render(
    <PreferencesProvider language="en">
      <LanguageToggle />
      <CaptionControls
        projectId={PROJECT}
        stored={stored}
        assetId={ID}
        disabled={false}
        onSaved={() => {}}
        api={staleUndoApi(stored)}
      />
    </PreferencesProvider>,
  );
  const announcements = recordAnnouncements(view.container);
  try {
    // The persistent count is plain text in the interface language, never a live region.
    readable(english, arabic, ["count"]);
    switchToArabic();
    readable(arabic, english, ["count"]);
    switchToEnglish();
    readable(english, arabic, ["count"]);
    assert.equal(screen.getByRole("status").textContent, "");
    assert.deepEqual(announcements.said, []);

    await untilUndoReady();
    fireEvent.click(undoButton());
    assert.equal((await screen.findByRole("alert")).textContent, english.error);
    assert.deepEqual(announcements.said, [english.error]);
    // The race re-checks eligibility; that re-check must not repeat the alert.
    await untilUndoReady();
    assert.deepEqual(announcements.said, [english.error]);
    switchToArabic();
    // The switch empties the announcer silently; the visible error is the Arabic copy.
    assert.ok(!screen.queryByRole("alert"), "the announcer still holds the alert");
    readable(arabic, english, ["count", "error"]);
    switchToEnglish();
    assert.ok(!screen.queryByRole("alert"), "the announcer still holds the alert");
    readable(english, arabic, ["count", "error"]);
    assert.deepEqual(announcements.said, [english.error]);

    // A new message is announced once, in the language it arrives in.
    switchToArabic();
    fireEvent.change(screen.getByLabelText("قيمة لون التمييز بالنظام السداسي العشري"), {
      target: { value: "#ff00ff" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تحديث نمط الترجمة" }));
    await waitFor(() =>
      assert.equal(screen.getByRole("status").textContent, `${arabic.notice} ${arabic.count}`),
    );
    assert.equal(screen.getByRole("status").getAttribute("lang"), "ar");
    readable(arabic, english, ["count", "notice"]);
    switchToEnglish();
    assert.equal(screen.getByRole("status").textContent, "");
    readable(english, arabic, ["count", "notice"]);
    // The same error again is a new message, so it is announced again.
    await untilUndoReady();
    fireEvent.click(undoButton());
    assert.equal((await screen.findByRole("alert")).textContent, english.error);
    assert.deepEqual(announcements.said, [
      english.error,
      `${arabic.notice} ${arabic.count}`,
      english.error,
    ]);
  } finally {
    announcements.stop();
    restoreEnglish();
    cleanup();
  }
});

test("caption announcements leave their live region after a pause", async (t) => {
  const stored = fixture();
  render(
    <PreferencesProvider language="en">
      <CaptionControls
        projectId={PROJECT}
        stored={stored}
        assetId={ID}
        disabled={false}
        onSaved={() => {}}
        api={staleUndoApi(stored)}
      />
    </PreferencesProvider>,
  );
  try {
    // Undo needs the undo-target answer first; waitFor runs before setTimeout is mocked.
    await untilUndoReady();
    // Mock only setTimeout, before the alert schedules its pause; async test helpers are avoided.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    fireEvent.click(undoButton());
    for (let turn = 0; turn < 50 && !screen.queryByRole("alert"); turn += 1)
      await act(async () => {});
    assert.equal(
      screen.getByRole("alert").textContent,
      "This caption edit can no longer be undone.",
    );
    act(() => t.mock.timers.tick(6_999));
    assert.ok(screen.queryByRole("alert"));
    act(() => t.mock.timers.tick(1));
    assert.ok(!screen.queryByRole("alert"), "the announcer still holds the alert");
    assert.ok(screen.getByText("This caption edit can no longer be undone."));
  } finally {
    t.mock.timers.reset();
    cleanup();
  }
});

test("caption form restores saved style and preserves fields outside the edited controls", async () => {
  const stored = fixture();
  const original: CaptionStyle = {
    color: "#eeeeee",
    background: "#111111",
    highlight: "#00ff00",
    outline: "#222222",
    outlinePx: 1,
    shadowPx: 2,
    font: "DejaVu Sans",
    fontSize: 20,
    direction: "rtl",
    preset: "landscape",
    marginPermille: 10,
  };
  stored.timeline.captionsV1 = [
    {
      id: CLIP,
      assetId: ID,
      sourceSha256: "b".repeat(64),
      style: original,
      evidence: { kind: "media-analysis", documentSha256: "c".repeat(64), version: "1.1.0" },
      blocks: [
        {
          startUs: "0",
          endUs: "1500000",
          lines: [[{ text: "Hello", startUs: "0", endUs: "1000000", confidence: 0.9 }]],
        },
      ],
    },
  ];
  const originalSnapshot = JSON.stringify(stored);
  let submitted: Record<string, unknown> | null = null;
  const props = {
    projectId: PROJECT,
    stored,
    assetId: ID,
    disabled: false,
    onSaved: () => {},
    api: async <T,>(url: string, options?: RequestInit) => {
      if (url.endsWith("/undo-target"))
        return {
          ok: true as const,
          data: { stateSha256: stored.stateSha256, commandId: null } as T,
        };
      submitted = JSON.parse(String(options?.body)) as Record<string, unknown>;
      return { ok: true as const, data: stored as T };
    },
  };
  const renderControls = (timeline: EditorTimeline) => (
    <PreferencesProvider language="en">
      <LanguageToggle />
      <CaptionControls {...props} stored={timeline} />
    </PreferencesProvider>
  );
  const view = render(renderControls(stored));
  try {
    const style = screen.getByRole("button", { name: "Update caption style" });
    const hint = "Change a style setting to enable this update.";
    assert.equal(style.getAttribute("aria-disabled"), "true");
    assert.equal(style.getAttribute("aria-describedby"), screen.getByText(hint).id);
    switchToArabic();
    assert.equal(
      screen.getByRole("button", { name: "تحديث نمط الترجمة" }).getAttribute("aria-describedby"),
      screen.getByText("غيّر أحد إعدادات النمط لتتمكّن من تحديثه.").id,
    );
    switchToEnglish();
    fireEvent.click(style);
    assert.equal(submitted, null);
    assert.equal(
      (screen.getByLabelText("Caption highlight color") as HTMLInputElement).value,
      "#00ff00",
    );
    assert.equal((screen.getByLabelText("Caption direction") as HTMLSelectElement).value, "rtl");
    fireEvent.change(screen.getByLabelText("Caption highlight color"), {
      target: { value: "#ff00ff" },
    });
    assert.equal(style.getAttribute("aria-disabled"), null);
    assert.equal(screen.queryByText(hint), null);
    fireEvent.change(screen.getByLabelText("Caption highlight color"), {
      target: { value: original.highlight },
    });
    assert.equal(style.getAttribute("aria-disabled"), "true");
    fireEvent.click(style);
    assert.equal(submitted, null);
    fireEvent.change(screen.getByLabelText("Caption highlight color"), {
      target: { value: "#ff00ff" },
    });
    fireEvent.change(screen.getByRole("slider", { name: "Font size" }), {
      target: { value: "70" },
    });
    const afterSplit = structuredClone(stored);
    afterSplit.stateSha256 = "d".repeat(64);
    const clips = afterSplit.timeline.tracks[0]!.clips;
    clips[0]!.outPoint = "1000000";
    clips.push({
      ...clips[0]!,
      id: "new-clip",
      inPoint: "1000000",
      outPoint: "2000000",
      timelineStartUs: "1000000",
    });
    view.rerender(renderControls(afterSplit));
    assert.equal(
      (screen.getByLabelText("Caption highlight color") as HTMLInputElement).value,
      "#ff00ff",
    );
    assert.equal(
      (screen.getByRole("slider", { name: "Font size" }) as HTMLInputElement).value,
      "70",
    );
    assert.equal(style.getAttribute("aria-disabled"), null);
    style.focus();
    fireEvent.click(style);
    await waitFor(() => assert.notEqual(submitted, null));
    await waitFor(() =>
      assert.match(screen.getByRole("status").textContent!, /Caption style saved/),
    );
    assert.equal(style.getAttribute("aria-disabled"), "true");
    assert.equal(document.activeElement, style);
    assert.deepEqual((submitted as unknown as { style: CaptionStyle }).style, {
      ...original,
      highlight: "#ff00ff",
      fontSize: 70,
    });
    assert.equal(JSON.stringify(stored), originalSnapshot);
    assert.deepEqual(Object.keys(submitted!).sort(), ["requestId", "stateSha256", "style"]);
    assert.equal(
      (submitted as unknown as { stateSha256: string }).stateSha256,
      afterSplit.stateSha256,
    );
    const restored = structuredClone(stored);
    restored.stateSha256 = "e".repeat(64);
    restored.timeline.captionsV1![0]!.style = {
      ...original,
      highlight: "#ffff00",
      direction: "ltr",
    };
    fireEvent.change(screen.getByLabelText("Caption direction"), { target: { value: "ltr" } });
    assert.equal(style.getAttribute("aria-disabled"), null);
    view.rerender(renderControls(restored));
    await waitFor(() => {
      assert.equal(
        (screen.getByLabelText("Caption highlight color") as HTMLInputElement).value,
        "#ffff00",
      );
      assert.equal((screen.getByLabelText("Caption direction") as HTMLSelectElement).value, "ltr");
      assert.equal(style.getAttribute("aria-disabled"), "true");
    });
  } finally {
    restoreEnglish();
    cleanup();
  }
});

test("caption commands expose busy state, ignore repeat activation, and retain focus on error", async () => {
  const stored = fixture();
  let settle!: (result: ApiResult<never>) => void;
  const response = new Promise<ApiResult<never>>((resolve) => {
    settle = resolve;
  });
  let writes = 0;
  render(
    <CaptionControls
      projectId={PROJECT}
      stored={stored}
      assetId={ID}
      disabled={false}
      onSaved={() => assert.fail("a failed command cannot save")}
      api={async <T,>(url: string) => {
        if (url.endsWith("/undo-target"))
          return {
            ok: true,
            data: { stateSha256: stored.stateSha256, commandId: UNDO_COMMAND } as T,
          };
        writes += 1;
        return response;
      }}
    />,
  );
  try {
    const region = screen.getByRole("region", { name: "Word-synchronized captions" });
    const undo = undoButton();
    const add = within(region).getByRole("button", { name: "Add word-synchronized captions" });
    await untilUndoReady();
    undo.focus();
    act(() => {
      fireEvent.click(undo);
      fireEvent.click(undo);
    });
    assert.equal(region.getAttribute("aria-busy"), "true");
    for (const button of within(region).getAllByRole<HTMLButtonElement>("button")) {
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.disabled, false);
    }
    assert.equal(document.activeElement, undo);
    fireEvent.click(undo);
    fireEvent.click(add);
    assert.equal(writes, 1);

    settle({ ok: false, status: 500, message: proxyError.EDITOR_REQUEST_FAILED });
    assert.equal(
      (await within(region).findByRole("alert")).textContent,
      "The editing request could not be completed. Try again.",
    );
    assert.equal(region.getAttribute("aria-busy"), null);
    assert.equal(undo.getAttribute("aria-disabled"), null);
    assert.equal(document.activeElement, undo);
  } finally {
    cleanup();
  }
});
function api(): EditorApi {
  return {
    create: async () => ({ ok: true, data: fixture() }),
    read: async () => ({ ok: true, data: fixture() }),
    edit: async () => ({ ok: true, data: fixture() }),
    render: async () => ({
      ok: true,
      data: { jobId: ID, status: "Completed", attempt: 1, updatedAt: "1" },
    }),
    job: async () => ({
      ok: true,
      data: { jobId: ID, status: "Completed", attempt: 1, updatedAt: "1" },
    }),
    cancel: async () => ({
      ok: true,
      data: { jobId: ID, status: "Cancelled", attempt: 1, updatedAt: "1" },
    }),
    download: async () => ({
      ok: true,
      data: {
        previewUrl: "https://storage.test/preview",
        downloadUrl: "https://storage.test/download",
        expiresInSeconds: 60,
      },
    }),
  };
}

test("manual time entry preserves exact microseconds and rejects ambiguous input", () => {
  assert.equal(secondsToUs("1.000001"), "1000001");
  assert.equal(secondsToUs("0.04"), "40000");
  for (const value of ["-1", "1e3", "01", "1.0000001", "1\n", "Infinity", " 1"])
    assert.throws(() => secondsToUs(value));
});

test("trim submits the saved basis and canonical times; a stale response cannot look applied", async () => {
  cleanup();
  const client = api();
  const calls: unknown[] = [];
  client.edit = async (project, id, operation, body) => {
    calls.push({ project, id, operation, body });
    return { ok: false, status: 409, message: "Reload the timeline." };
  };
  render(<ManualEditor projectId={PROJECT} initialTimelineId={ID} api={client} />);
  await screen.findByRole("region", { name: "Timeline" });
  fireEvent.change(screen.getByLabelText("Trim start (timeline seconds)"), {
    target: { value: "0.300001" },
  });
  fireEvent.change(screen.getByLabelText("Trim end (timeline seconds)"), {
    target: { value: "1.6" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply trim" }));
  await screen.findByRole("alert");
  assert.deepEqual(calls, [
    {
      project: PROJECT,
      id: ID,
      operation: "trim",
      body: {
        stateSha256: "a".repeat(64),
        clipId: CLIP,
        startUs: "300001",
        endUs: "1600000",
      },
    },
  ]);
  assert.equal(
    screen.getByRole("region", { name: "Timeline" }).getAttribute("data-timeline-sha256"),
    "a".repeat(64),
  );
  cleanup();
});
test("a metadata-only reload must not overwrite draft trim and split coordinates", async () => {
  cleanup();
  render(<ManualEditor projectId={PROJECT} initialTimelineId={ID} api={api()} />);
  await screen.findByRole("region", { name: "Timeline" });
  fireEvent.change(screen.getByLabelText("Trim end (timeline seconds)"), {
    target: { value: "1.6" },
  });
  fireEvent.change(screen.getByLabelText("Split at (timeline seconds)"), {
    target: { value: "0.7" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload saved timeline" }));
  await waitFor(() =>
    assert.equal(
      (screen.getByRole("button", { name: "Reload saved timeline" }) as HTMLButtonElement).disabled,
      false,
    ),
  );
  assert.equal(
    (screen.getByLabelText("Trim end (timeline seconds)") as HTMLInputElement).value,
    "1.6",
  );
  assert.equal(
    (screen.getByLabelText("Split at (timeline seconds)") as HTMLInputElement).value,
    "0.7",
  );
  cleanup();
});
test("time entry is disabled during a pending response and draft coordinates survive an unchanged clip", async () => {
  cleanup();
  const client = api();
  let reads = 0,
    resume: ((value: Awaited<ReturnType<EditorApi["read"]>>) => void) | undefined;
  client.read = async () =>
    ++reads === 1
      ? { ok: true, data: fixture() }
      : new Promise((resolve) => {
          resume = resolve;
        });
  render(<ManualEditor projectId={PROJECT} initialTimelineId={ID} api={client} />);
  await screen.findByRole("region", { name: "Timeline" });
  fireEvent.change(screen.getByLabelText("Trim end (timeline seconds)"), {
    target: { value: "1.6" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload saved timeline" }));
  for (const name of [
    "Trim start (timeline seconds)",
    "Trim end (timeline seconds)",
    "Split at (timeline seconds)",
  ])
    assert.equal((screen.getByLabelText(name) as HTMLInputElement).disabled, true);
  assert.ok(resume);
  resume({ ok: true, data: fixture() });
  await waitFor(() =>
    assert.equal(
      (screen.getByLabelText("Trim end (timeline seconds)") as HTMLInputElement).disabled,
      false,
    ),
  );
  assert.equal(
    (screen.getByLabelText("Trim end (timeline seconds)") as HTMLInputElement).value,
    "1.6",
  );
  cleanup();
});

test("unmount aborts the timeline read and denied refresh clears previously loaded content", async () => {
  cleanup();
  const pending = api();
  let signal: AbortSignal | undefined;
  pending.read = async (_p, _id, requestSignal) => {
    signal = requestSignal;
    return new Promise<never>(() => {});
  };
  const mounted = render(<ManualEditor projectId={PROJECT} initialTimelineId={ID} api={pending} />);
  await waitFor(() => assert.ok(signal));
  mounted.unmount();
  assert.equal(signal?.aborted, true);
  const client = api();
  let reads = 0;
  client.read = async () =>
    ++reads === 1
      ? { ok: true, data: fixture() }
      : { ok: false, status: 403, message: "Access revoked." };
  render(<ManualEditor projectId={PROJECT} initialTimelineId={ID} api={client} />);
  await screen.findByRole("region", { name: "Timeline" });
  fireEvent.click(screen.getByRole("button", { name: "Reload saved timeline" }));
  const alert = await screen.findByRole("alert");
  assert.equal(alert.textContent, "Access revoked.");
  assert.deepEqual(screen.getAllByText("Access revoked."), [alert]);
  const bar = within(screen.getByRole("region", { name: "Project bar" }));
  assert.equal(bar.getByRole("status").textContent, "Not loaded");
  assert.equal(bar.queryByTitle("Saved timeline state"), null);
  assert.equal(screen.queryByRole("region", { name: "Timeline" }), null);
  cleanup();
});
test("a caption write that keeps the same revision still re-checks the caller's undo target", async () => {
  const stored = fixture();
  stored.timeline.captionsV1 = [
    {
      id: CLIP,
      assetId: ID,
      sourceSha256: "b".repeat(64),
      style: {
        color: "#eeeeee",
        background: "#111111",
        highlight: "#00ff00",
        outline: "#222222",
        outlinePx: 1,
        shadowPx: 2,
        font: "DejaVu Sans",
        fontSize: 20,
        direction: "ltr",
        preset: "landscape",
        marginPermille: 10,
      },
      evidence: { kind: "media-analysis", documentSha256: "c".repeat(64), version: "1.1.0" },
      blocks: [],
    },
  ];
  const OWN = "018f6b6e-7c3a-7000-8000-00000000000b";
  let checks = 0;
  render(
    <CaptionControls
      projectId={PROJECT}
      stored={stored}
      assetId={ID}
      disabled={false}
      onSaved={() => {}}
      api={async <T,>(url: string) => {
        if (url.endsWith("/captions/undo-target")) {
          checks += 1;
          return {
            ok: true as const,
            data: { stateSha256: stored.stateSha256, commandId: checks === 1 ? null : OWN } as T,
          };
        }
        return { ok: true as const, data: stored as T };
      }}
    />,
  );
  try {
    const undo = screen.getByRole<HTMLButtonElement>("button", { name: "Undo last caption edit" });
    await waitFor(() => assert.equal(checks, 1));
    assert.equal(undo.getAttribute("aria-disabled"), "true");
    // Exercise the re-check even if the API returns the same revision after a changed style.
    fireEvent.change(screen.getByLabelText("Highlight hex value"), {
      target: { value: "#ff00ff" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update caption style" }));
    await waitFor(() => assert.equal(checks, 2));
    await untilUndoReady();
  } finally {
    cleanup();
  }
});
