import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { EditorApi, EditorTimeline } from "../editor-contract";
import { LIVE_MEDIA, liveProject, liveTransports } from "../live-transports-test-fixture";
import type { ApiResult } from "../project-contract";
import type {
  ConfirmedSilence,
  SilenceConfirmation,
  SilenceProposal,
  SilenceReceipt,
  SilenceReviewApi,
} from "../silence-contract";
import type { SilenceConflictCode } from "../silence-conflict";
import { ManualEditor } from "../presentation/manual-editor";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { browserSilenceApi } from "../presentation/silence-api";
import { sessionClient } from "../presentation/session-client";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { createLiveWorkspace } from "./live-capabilities";

afterEach(cleanup);

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const TIMELINE = "018f6b6e-7c3a-7000-8000-000000000002";
const CLIP = "018f6b6e-7c3a-7000-8000-000000000003";
const TAIL = "018f6b6e-7c3a-7000-8000-000000000005";
const COMMAND = "018f6b6e-7c3a-7000-8000-000000000009";
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Clip = EditorTimeline["timeline"]["tracks"][number]["clips"][number];
const whole: Clip = {
  id: CLIP,
  sourceId: LIVE_MEDIA,
  inPoint: "0",
  outPoint: "10000000",
  timelineStartUs: "0",
};
const saved = (sha = "a", clips = [whole]): EditorTimeline => ({
  stateSha256: sha.repeat(64),
  timeline: {
    id: TIMELINE,
    projectId: PROJECT,
    composition: {
      width: 640,
      height: 360,
      durationUs: "10000000",
      frameRate: { numerator: "30", denominator: "1" },
    },
    tracks: [{ id: TIMELINE, clips }],
  },
});
const cutSaved = saved("b", [
  { ...whole, outPoint: "2000000" },
  { ...whole, id: TAIL, inPoint: "4000000", timelineStartUs: "2000000" },
]);

const id = (n: number) => String(n).repeat(64);
const cut = (n: number, startUs: string, endUs: string) => {
  const range = { startUs, endUs };
  return { id: id(n), timeline: range, source: range, silence: range, loudestRmsDbfs: -70.4 };
};
const CUTS = [
  cut(1, "2000000", "3500000"),
  cut(2, "5000000", "5500000"),
  cut(3, "8000000", "8250000"),
];
const proposalFor = (
  clipId: string,
  paddingUs: string,
  change: Partial<SilenceProposal> = {},
): SilenceProposal => ({
  mode: "creator-reviewed",
  timelineId: TIMELINE,
  clipId,
  stateSha256: "a".repeat(64),
  analysisSha256: "f".repeat(64),
  paddingUs,
  cuts: CUTS,
  remaining: 0,
  ...change,
});
const ok = <T,>(data: T): ApiResult<T> => ({ ok: true, data });
const conflict = (code?: SilenceConflictCode) =>
  ({ ok: false, status: 409, message: "EDITOR_CONFLICT", ...(code ? { code } : {}) }) as const;
const receipt = (change: Partial<SilenceReceipt> = {}): SilenceReceipt => ({
  id: COMMAND,
  status: "committed",
  createdAt: "2026-12-24T10:00:00.000Z",
  cutCount: 2,
  removedUs: "1750000",
  undoable: true,
  ...change,
});

interface Script {
  propose?: (
    clip: string,
    paddingUs: string,
    call: number,
  ) => ApiResult<SilenceProposal> | Promise<ApiResult<SilenceProposal>>;
  history?: (call: number) => ApiResult<readonly SilenceReceipt[]>;
  apply?: (
    body: SilenceConfirmation,
    call: number,
  ) => ApiResult<ConfirmedSilence> | Promise<ApiResult<ConfirmedSilence>>;
  undo?: (command: string, sha: string) => ApiResult<EditorTimeline>;
  read?: EditorApi["read"];
  role?: "owner" | "editor" | "viewer";
  language?: "en" | "ar";
}

/** Mounts the live editor with a scripted silence API and opens the Silences tool. */
async function review(script: Script = {}) {
  const calls = {
    propose: [] as { clip: string; paddingUs: string }[],
    history: 0,
    apply: [] as SilenceConfirmation[],
    undo: [] as { command: string; sha: string }[],
    edits: 0,
  };
  let current = saved();
  const silence: SilenceReviewApi = {
    propose: async (_project, _timeline, clip, paddingUs) => {
      calls.propose.push({ clip, paddingUs });
      return (
        script.propose?.(clip, paddingUs, calls.propose.length) ??
        ok(
          proposalFor(clip, paddingUs, {
            stateSha256: current.stateSha256,
            ...(current.stateSha256 === cutSaved.stateSha256 ? { cuts: [] } : {}),
          }),
        )
      );
    },
    history: async () => script.history?.(++calls.history) ?? ok([]),
    apply: async (_project, _timeline, body) => {
      calls.apply.push(body);
      const result = (await script.apply?.(body, calls.apply.length)) ?? {
        ok: true,
        data: {
          ...cutSaved,
          commandId: COMMAND,
          cutCount: body.confirmedIds.length,
          removedUs: "1750000",
        },
      };
      if (result.ok) current = result.data;
      return result;
    },
    undo: async (_project, _timeline, command, sha) => {
      calls.undo.push({ command, sha });
      const result = script.undo?.(command, sha) ?? ok(saved());
      if (result.ok) current = result.data;
      return result;
    },
  };
  const base = liveTransports();
  const workspace = createLiveWorkspace(
    liveTransports({
      projects: {
        listProjects: async () => ok([liveProject({ id: PROJECT, role: script.role ?? "owner" })]),
      },
      editor: {
        ...base.editor,
        read: script.read ?? (async () => ok(current)),
        edit: async () => {
          calls.edits++;
          return { ok: false, status: 500, message: "EDITOR_REQUEST_FAILED" };
        },
      },
      silence,
    }),
  );
  const language = script.language ?? "en";
  render(
    <PreferencesProvider language={language}>
      <div dir={language === "ar" ? "rtl" : "ltr"} lang={language}>
        <WorkspaceProvider capabilities={workspace}>
          <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
        </WorkspaceProvider>
      </div>
    </PreferencesProvider>,
  );
  const tool = await screen.findByRole("button", {
    name: language === "ar" ? "الصمت" : "Silences",
  });
  await screen.findByRole("region", { name: language === "ar" ? "الخط الزمني" : "Timeline" });
  fireEvent.click(tool);
  const panel = within(
    await screen.findByRole("region", {
      name: language === "ar" ? "مراجعة الصمت" : "Silence review",
    }),
  );
  return { calls, panel, tool, workspace };
}

type Panel = Awaited<ReturnType<typeof review>>["panel"];
const box = (panel: Panel, name: string | RegExp) =>
  panel.getByRole("checkbox", { name }) as HTMLInputElement;
const applyButton = (panel: Panel) => panel.getByRole("button", { name: /^Remov.* silences/ });

async function confirm(panel: Panel) {
  fireEvent.click(applyButton(panel));
  const dialog = await screen.findByRole("dialog", { name: "Remove the selected silences?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove silences" }));
}

/** Every text that the panel's status region announces from now on, in order. */
function announcements(panel: Panel) {
  const status = panel.getByRole("status");
  const heard: string[] = [];
  const observer = new window.MutationObserver(() => {
    const text = status.textContent!;
    if (text && text !== heard.at(-1)) heard.push(text);
  });
  observer.observe(status as never, { childList: true, characterData: true, subtree: true });
  return heard;
}

const setPadding = (panel: Panel, value: string) =>
  fireEvent.change(panel.getByLabelText("Sound kept around speech"), { target: { value } });

/** Replaces the media playback that the test DOM does not have. */
async function withPlayback(run: (count: { plays: number; pauses: number }) => Promise<void>) {
  const prototype = window.HTMLMediaElement.prototype as HTMLMediaElement;
  const original = { play: prototype.play, pause: prototype.pause };
  const count = { plays: 0, pauses: 0 };
  prototype.play = async () => void count.plays++;
  prototype.pause = () => void count.pauses++;
  try {
    await run(count);
  } finally {
    cleanup();
    Object.assign(prototype, original);
  }
}
const loaded = (video: HTMLElement) =>
  fireEvent(video, new window.Event("loadedmetadata") as unknown as Event);

test("a proposal lists every cut, and nothing is saved by opening, choosing or cancelling", async () => {
  const { calls, panel } = await review();
  const first = await panel.findByRole("checkbox", { name: /^Cut 1 · 1\.5 s/ });
  assert.match(first.closest("label")!.textContent!, /00:00:02:00 – 00:00:03:15/);
  assert.match(first.closest("label")!.textContent!, /-70 dBFS/);
  assert.equal(panel.getAllByRole("checkbox", { name: /^Cut/ }).length, 3);
  assert.ok(panel.getByText("Selected: 3 of 3 · 2.25 s"));

  const all = box(panel, "Select all cuts");
  assert.equal(all.checked, true);
  fireEvent.click(box(panel, /^Cut 2/));
  assert.equal(all.getAttribute("aria-checked"), "mixed");
  assert.ok(panel.getByText("Selected: 2 of 3 · 1.75 s"));
  fireEvent.click(all);
  assert.equal(box(panel, /^Cut 2/).checked, true);
  fireEvent.click(all);
  assert.ok(panel.getByText("Selected: 0 of 3 · 0 s"));
  const remove = applyButton(panel);
  assert.equal(remove.getAttribute("aria-disabled"), "true");
  assert.equal(
    document.getElementById(remove.getAttribute("aria-describedby")!)?.textContent,
    "Select at least one cut to remove.",
  );
  fireEvent.click(remove);
  assert.equal(screen.queryByRole("dialog"), null);

  fireEvent.click(all);
  fireEvent.click(remove);
  const dialog = await screen.findByRole("dialog", { name: "Remove the selected silences?" });
  assert.match(dialog.textContent!, /Selected: 3 of 3 · 2\.25 s/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep reviewing" }));
  await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
  assert.deepEqual(calls.apply, []);
  assert.equal(calls.edits, 0);
  assert.deepEqual(calls.propose, [{ clip: CLIP, paddingUs: "100000" }]);
});

test("a confirmation sends only the selected IDs and pins, then shows the result with Undo", async () => {
  const { calls, panel } = await review({
    history: (call) => ok(call > 1 ? [receipt()] : []),
  });
  fireEvent.click(await panel.findByRole("checkbox", { name: /^Cut 2/ }));
  await confirm(panel);
  await panel.findByText("Silences removed. Cuts: 2. Time removed: 1.75 s.", {
    selector: ".ui-label",
  });
  assert.equal(calls.apply.length, 1);
  const { requestId, ...body } = calls.apply[0]!;
  assert.match(requestId, UUID_V7);
  assert.deepEqual(body, {
    stateSha256: "a".repeat(64),
    analysisSha256: "f".repeat(64),
    clipId: CLIP,
    paddingUs: "100000",
    confirmedIds: [id(1), id(3)],
  });
  const region = screen.getByRole("region", { name: "Timeline" });
  assert.equal(region.getAttribute("data-timeline-sha256"), "b".repeat(64));
  assert.match(panel.getByRole("status").textContent!, /Silences removed/);
  assert.ok(await panel.findByText(/No silence in Clip 1 can be removed safely/));
  assert.equal(calls.edits, 0, "no trim or split stands in for the server edit");

  fireEvent.click(panel.getByRole("button", { name: "Undo" }));
  await panel.findByText("The silences were put back.", { selector: ".ui-label" });
  assert.deepEqual(calls.undo, [{ command: COMMAND, sha: "b".repeat(64) }]);
  assert.equal(region.getAttribute("data-timeline-sha256"), "a".repeat(64));
  // The same state gives the same IDs, so the earlier choice is still there.
  assert.equal(
    ((await panel.findByRole("checkbox", { name: /^Cut 2/ })) as HTMLInputElement).checked,
    false,
  );
});

test("a second activation while a confirmation is pending sends nothing", async () => {
  let finish!: (result: ApiResult<ConfirmedSilence>) => void;
  const { calls, panel } = await review({
    apply: () => new Promise((resolve) => (finish = resolve)),
  });
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  await confirm(panel);
  const pending = await panel.findByRole("button", { name: "Removing silences…" });
  assert.equal(pending.getAttribute("aria-disabled"), "true");
  assert.equal(pending.getAttribute("aria-busy"), "true");
  assert.equal(box(panel, /^Cut 1/).disabled, true);
  fireEvent.click(pending);
  assert.equal(screen.queryByRole("dialog"), null);
  assert.match(
    within(screen.getByRole("region", { name: "Project bar" })).getByRole("status").textContent!,
    /Saving/,
  );
  await act(async () =>
    finish(ok({ ...cutSaved, commandId: COMMAND, cutCount: 3, removedUs: "2250000" })),
  );
  assert.equal(calls.apply.length, 1);
  await panel.findByRole("button", { name: "Undo" });
});

test("an unanswered confirmation is retried with the same identity, a changed one is not", async () => {
  const { calls, panel } = await review({
    apply: () => ({ ok: false, status: 502, message: "EDITOR_REQUEST_FAILED" }),
  });
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  await confirm(panel);
  await panel.findByText("You can safely try again. The same edit is never applied twice.");
  assert.match(
    panel.getByRole("alert").textContent!,
    /The editing request could not be completed\. Try again\./,
  );
  await confirm(panel);
  await waitFor(() => assert.equal(calls.apply.length, 2));
  assert.equal(calls.apply[1]!.requestId, calls.apply[0]!.requestId);
  await waitFor(() => assert.equal(box(panel, /^Cut 3/).disabled, false));
  fireEvent.click(box(panel, /^Cut 3/));
  await confirm(panel);
  await waitFor(() => assert.equal(calls.apply.length, 3));
  assert.notEqual(calls.apply[2]!.requestId, calls.apply[0]!.requestId);
});

for (const code of ["stale_proposal", "request_reused", undefined] as const) {
  test(`a confirmation refused with ${code ?? "no code"} offers a refresh and keeps nothing`, async () => {
    let server = saved();
    const { calls, panel } = await review({
      read: async () => ok(server),
      propose: (clip, paddingUs) =>
        ok(
          proposalFor(clip, paddingUs, {
            stateSha256: server.stateSha256,
            cuts: server.stateSha256 === "c".repeat(64) ? [CUTS[1]!] : CUTS,
          }),
        ),
      apply: () => conflict(code),
    });
    await panel.findByRole("checkbox", { name: /^Cut 1/ });
    server = saved("c");
    await confirm(panel);
    assert.match(
      (await panel.findByRole("alert")).textContent!,
      /^Nothing was removed, because the timeline or its analysis changed\./,
    );
    assert.equal(panel.queryByRole("checkbox"), null, "a stale list cannot be confirmed again");
    fireEvent.click(panel.getByRole("button", { name: "Refresh silences" }));
    await panel.findByText("Selected: 1 of 1 · 0.5 s");
    assert.equal(
      screen.getByRole("region", { name: "Timeline" }).getAttribute("data-timeline-sha256"),
      "c".repeat(64),
    );
    assert.equal(calls.apply.length, 1, "a refresh applies nothing");
    assert.equal(panel.queryByRole("alert"), null);
  });
}

test("a proposal for a newer saved state is never offered over the older timeline", async () => {
  const { panel } = await review({
    propose: (clip, paddingUs) => ok(proposalFor(clip, paddingUs, { stateSha256: "d".repeat(64) })),
  });
  await panel.findByRole("button", { name: "Refresh silences" });
  assert.equal(panel.queryByRole("checkbox"), null);
});

for (const [code, text] of [
  ["analysis_unavailable", /analysis of this video is not ready yet/],
  ["silence_not_measured", /Silence was not measured/],
  ["transcript_unavailable", /no finished transcript/],
] as const) {
  test(`a proposal refused with ${code} says what is missing and can be retried`, async () => {
    const { panel } = await review({
      propose: (clip, paddingUs, call) =>
        call === 1 ? conflict(code) : ok(proposalFor(clip, paddingUs)),
    });
    await panel.findByText(text, { selector: ".ui-label" });
    assert.equal(panel.queryByRole("button", { name: "Refresh silences" }), null);
    fireEvent.click(panel.getByRole("button", { name: "Retry" }));
    await panel.findByRole("checkbox", { name: /^Cut 1/ });
  });
}

test("loading, no silences and a failed read each have their own state", async () => {
  let settle!: (result: ApiResult<SilenceProposal>) => void;
  const { panel } = await review({
    propose: (clip, paddingUs, call) =>
      call === 1
        ? new Promise((resolve) => (settle = resolve))
        : call === 2
          ? { ok: false, status: 500, message: "EDITOR_REQUEST_FAILED" }
          : ok(proposalFor(clip, paddingUs)),
  });
  assert.ok(panel.getByText("Looking for silences in Clip 1…"));
  await act(async () => settle(ok(proposalFor(CLIP, "100000", { cuts: [] }))));
  assert.ok(panel.getByText(/No silence in Clip 1/, { selector: ".ui-caption" }));
  assert.equal(panel.queryByRole("button", { name: /^Remov/ }), null);

  fireEvent.change(panel.getByLabelText("Sound kept around speech"), {
    target: { value: "250000" },
  });
  assert.match((await panel.findByRole("alert")).textContent!, /could not be completed/);
  fireEvent.click(panel.getByRole("button", { name: "Retry" }));
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
});

test("the padding of the proposal is confirmed with it", async () => {
  const { calls, panel } = await review();
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  fireEvent.change(panel.getByLabelText("Sound kept around speech"), {
    target: { value: "500000" },
  });
  await waitFor(() => assert.equal(calls.propose.at(-1)?.paddingUs, "500000"));
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  await confirm(panel);
  await waitFor(() => assert.equal(calls.apply[0]?.paddingUs, "500000"));
});

test("a viewer reads the proposal and the history without any control that edits", async () => {
  const { calls, panel } = await review({ role: "viewer", history: () => ok([receipt()]) });
  await panel.findByText(/You have view access/);
  assert.equal((await panel.findAllByRole("button", { name: /^Preview cut/ })).length, 3);
  await panel.findByText("Cuts: 2 · 1.75 s");
  assert.equal(panel.queryByRole("checkbox"), null);
  assert.equal(panel.queryByRole("button", { name: /^Remov|Undo/ }), null);
  assert.deepEqual([calls.apply, calls.undo], [[], []]);
});

for (const code of ["not_undoable", undefined] as const) {
  test(`only an undoable edit offers Undo, and one refused with ${code ?? "no code"} offers a refresh`, async () => {
    const other = "018f6b6e-7c3a-7000-8000-00000000000a";
    const { calls, panel } = await review({
      history: () =>
        ok([receipt(), receipt({ id: other, status: "undone", undoable: false, cutCount: 7 })]),
      undo: () => conflict(code),
    });
    await panel.findByText("Cuts: 7 · 1.75 s");
    assert.ok(panel.getByText("Undone"));
    const undo = panel.getByRole("button", { name: /^Undo the silence edit of/ });
    fireEvent.click(undo);
    assert.match((await panel.findByRole("alert")).textContent!, /can no longer be undone/);
    assert.deepEqual(calls.undo, [{ command: COMMAND, sha: "a".repeat(64) }]);
    assert.ok(panel.getByRole("button", { name: "Refresh silences" }));
  });
}

test("silences beyond one edit continue in the last piece of the clip", async () => {
  const { calls, panel } = await review({
    propose: (clip, paddingUs, call) =>
      ok(
        proposalFor(clip, paddingUs, {
          stateSha256: (call === 1 ? "a" : "b").repeat(64),
          remaining: call === 1 ? 12 : 0,
        }),
      ),
  });
  await panel.findByText("Silences later in this clip, for the next review: 12");
  await confirm(panel);
  const next = await panel.findByRole("button", { name: "Review the next part" });
  const heard = announcements(panel);
  next.focus();
  fireEvent.click(next);
  await waitFor(() => assert.equal(calls.propose.at(-1)?.clip, TAIL));
  assert.ok(await panel.findByText("Proposed cuts in Clip 2", { selector: "legend" }));
  await waitFor(() => assert.deepEqual(heard, ["Proposed cuts in Clip 2: 3."]));
  assert.equal(panel.queryByRole("button", { name: "Review the next part" }), null);
  assert.ok(panel.getByRole("button", { name: "Undo" }), "the result stays");
  assert.equal(
    document.activeElement,
    screen.getByRole("region", { name: "Silence review" }),
    "focus does not fall to the page when the used button goes away",
  );
});

test("the status region announces the newer of an edit and a proposal, each once", async () => {
  const { calls, panel } = await review();
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  const heard = announcements(panel);
  const removed = "Silences removed. Cuts: 3. Time removed: 1.75 s.";
  const none = "No silence in Clip 1 can be removed safely with this setting.";
  const shown = () => panel.findByText(none, { selector: ".ui-caption" });

  await confirm(panel);
  await shown();
  assert.deepEqual(heard, [removed], "the proposal after the edit does not cut the result short");

  setPadding(panel, "250000");
  await shown();
  await waitFor(() => assert.deepEqual(heard, [removed, none]));
  // The first setting again, so nothing may bring the old result back.
  setPadding(panel, "100000");
  await waitFor(() => assert.equal(calls.propose.at(-1)?.paddingUs, "100000"));
  await shown();
  await waitFor(() => assert.equal(panel.getByRole("status").textContent, none));
  assert.deepEqual(
    heard.filter((text) => text === removed),
    [removed],
  );
  assert.ok(panel.getByText(removed, { selector: ".ui-label" }), "the result stays on screen");

  fireEvent.click(panel.getByRole("button", { name: "Undo" }));
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  assert.equal(heard.at(-1), "The silences were put back.");
});

for (const [language, field, value, remove, reason] of [
  [
    "en",
    "Trim end (timeline seconds)",
    "9",
    "Remove selected silences",
    /unsaved trim draft that this edit would discard/,
  ],
  ["ar", /نهاية القص/, "9", "حذف الصمت المحدّد", /^لديك مسودة قصّ غير محفوظة/],
] as const) {
  test(`an unsaved trim draft blocks removing and undoing silences (${language})`, async () => {
    const { calls, panel } = await review({ language, history: () => ok([receipt()]) });
    await panel.findByRole("checkbox", { name: /1 · 1\.5/ });
    const undo = await panel.findByRole("button", { name: /^(Undo|التراجع)/ });
    const button = panel.getByRole("button", { name: remove });
    assert.equal(button.hasAttribute("aria-disabled"), false);

    const input = screen.getByLabelText(field) as HTMLInputElement;
    const savedValue = input.value;
    fireEvent.change(input, { target: { value } });
    for (const control of [button, undo]) {
      assert.equal(control.getAttribute("aria-disabled"), "true");
      assert.match(
        document.getElementById(control.getAttribute("aria-describedby")!)!.textContent!,
        reason,
      );
      fireEvent.click(control);
    }
    assert.equal(screen.queryByRole("dialog"), null);
    assert.deepEqual([calls.apply, calls.undo], [[], []]);
    assert.equal(input.value, value, "the draft is kept");

    fireEvent.change(input, { target: { value: savedValue } });
    assert.equal(button.hasAttribute("aria-disabled"), false);
    assert.equal(undo.hasAttribute("aria-disabled"), false);
  });
}

for (const [language, bar, undo, hint] of [
  ["en", "Project bar", "Undo", /Silence edits have their own undo in Silences\.$/],
  ["ar", "شريط المشروع", "تراجع", /يمكنك التراجع عن تعديلات الصمت من لوحة الصمت\.$/],
] as const) {
  test(`the unavailable global Undo names the Silences tool (${language})`, async () => {
    await review({ language });
    const button = within(screen.getByRole("region", { name: bar })).getByRole("button", {
      name: undo,
    });
    act(() => button.focus());
    await waitFor(() =>
      assert.match(
        document.getElementById(button.getAttribute("aria-describedby")!)!.textContent!,
        hint,
      ),
    );
  });
}

test("lost access clears the project content", async () => {
  await review({
    apply: () => ({ ok: false, status: 403, message: "EDITOR_ACCESS" }),
  });
  const panel = within(screen.getByRole("region", { name: "Silence review" }));
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  await confirm(panel);
  await screen.findByText("The timeline could not be loaded");
  assert.equal(document.querySelector("[data-timeline-sha256]"), null);
});

test("preview loads the source, plays exactly the cut and stops at its end", () =>
  withPlayback(async (count) => {
    const { panel } = await review();
    fireEvent.click(await panel.findByRole("button", { name: "Preview cut 2" }));
    const video = (await screen.findByLabelText("Source preview")) as HTMLVideoElement;
    assert.equal(count.plays, 0, "playback waits for the source");
    loaded(video);
    assert.equal(video.currentTime, 5);
    await waitFor(() => assert.equal(count.plays, 1));
    video.currentTime = 5.4;
    await waitFor(() =>
      assert.equal(document.querySelector("[data-current-time]")?.textContent, "00:00:05:12"),
    );
    assert.ok(screen.getByRole("button", { name: "Pause" }));
    assert.ok(panel.getByRole("button", { name: "Stop the preview of cut 2" }));
    assert.equal(panel.getAllByRole("button", { name: /^Preview cut/ }).length, 2);
    video.currentTime = 5.52;
    await screen.findByRole("button", { name: "Play" });
    assert.ok(count.pauses > 0);
    assert.equal(document.querySelector("[data-current-time]")?.textContent, "00:00:05:15");
    await panel.findByRole("button", { name: "Preview cut 2" });
    assert.equal(panel.queryByRole("button", { name: /^Stop/ }), null);
  }));

test("a playing cut is stopped from its own row, and only one row plays", () =>
  withPlayback(async (count) => {
    const { panel } = await review();
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    row.focus();
    fireEvent.click(row);
    // Stopping while the source still loads must not start it later.
    fireEvent.click(await panel.findByRole("button", { name: "Stop the preview of cut 1" }));
    const video = (await screen.findByLabelText("Source preview")) as HTMLVideoElement;
    loaded(video);
    assert.equal(row.textContent, "Preview");
    assert.equal(count.plays, 0);

    Object.defineProperty(video, "readyState", { value: 4 });
    fireEvent.click(row);
    await waitFor(() => assert.equal(count.plays, 1));
    assert.equal(row.textContent, "Stop");
    fireEvent.click(panel.getByRole("button", { name: "Preview cut 2" }));
    assert.ok(await panel.findByRole("button", { name: "Stop the preview of cut 2" }));
    assert.equal(row.textContent, "Preview");
    fireEvent.click(row);

    const paused = count.pauses;
    fireEvent.click(row);
    await screen.findByRole("button", { name: "Play" });
    assert.ok(count.pauses > paused);
    assert.equal(row.textContent, "Preview");
    assert.equal(document.activeElement, row, "focus stays on the control");

    // The player's own controls end the preview too.
    fireEvent.click(row);
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    await waitFor(() => assert.equal(row.textContent, "Preview"));

    // Another proposal takes the row away, and with it the only stop control in the panel.
    fireEvent.click(row);
    await screen.findByRole("button", { name: "Pause" });
    setPadding(panel, "250000");
    await screen.findByRole("button", { name: "Play" });
    await panel.findByRole("button", { name: "Preview cut 1" });
  }));

test("a source that cannot be loaded is reported in the panel", async () => {
  const { panel, workspace } = await review();
  workspace.media.getMediaPreview = (async () => ({
    ok: false,
    status: 500,
    message: "",
  })) as never;
  fireEvent.click(await panel.findByRole("button", { name: "Preview cut 1" }));
  assert.match((await panel.findByRole("alert")).textContent!, /preview could not be loaded/);
});

test("focus stays in the panel when a save removes the button that started it", async () => {
  const { panel } = await review();
  await panel.findByRole("checkbox", { name: /^Cut 1/ });
  applyButton(panel).focus();
  await confirm(panel);
  await panel.findByRole("button", { name: "Undo" });
  await panel.findByText(/No silence in Clip 1/, { selector: ".ui-caption" });
  await waitFor(() =>
    assert.ok(
      screen
        .getByRole("region", { name: "Silence review" })
        .contains(document.activeElement as unknown as Node),
    ),
  );
});

test("the review is Arabic and right to left, with left-to-right timecodes", async () => {
  const { calls, panel } = await review({ language: "ar", history: () => ok([receipt()]) });
  const first = await panel.findByRole("checkbox", { name: /^الجزء 1 · 1\.5 ث/ });
  assert.ok(first.closest('[dir="rtl"]'));
  assert.equal(first.closest("label")!.querySelector(".timecode")!.getAttribute("dir"), "ltr");
  fireEvent.click(panel.getByRole("button", { name: "حذف الصمت المحدّد" }));
  const dialog = await screen.findByRole("dialog", { name: "هل تريد حذف الصمت المحدّد؟" });
  assert.doesNotMatch(dialog.textContent!, /[A-Za-z]/);
  fireEvent.click(within(dialog).getByRole("button", { name: "حذف الصمت" }));
  await panel.findByText(/^حُذف الصمت\./, { selector: ".ui-label" });
  assert.equal(calls.apply.length, 1);
  assert.doesNotMatch(
    document.querySelector('[aria-label="مراجعة الصمت"]')!.textContent!,
    /[A-Za-z]{3,}/,
  );
});

test("the browser transport keeps a known conflict code and drops an unknown one", async (t) => {
  const bodies = [
    { ok: false, status: 409, message: "EDITOR_CONFLICT", code: "stale_proposal" },
    { ok: false, status: 409, message: "EDITOR_CONFLICT" },
    { ok: false, status: 409, message: "private detail", code: "private detail" },
  ];
  const urls: string[] = [];
  t.mock.method(sessionClient, "authenticatedFetch", async (url: string) => {
    urls.push(url);
    return Response.json(bodies.shift(), { status: 409 });
  });
  const { signal } = new AbortController();
  const propose = () => browserSilenceApi.propose(PROJECT, TIMELINE, CLIP, "100000", signal);
  assert.deepEqual(await propose(), conflict("stale_proposal"));
  assert.deepEqual(await propose(), conflict());
  assert.deepEqual(await propose(), { ok: false, status: 409, message: "" });
  assert.equal(
    urls[0],
    `/api/projects/${PROJECT}/editor/${TIMELINE}/silence-removals/proposal?clipId=${CLIP}&paddingUs=100000`,
  );
});
