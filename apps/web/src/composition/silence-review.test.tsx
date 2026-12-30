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
import type { MediaPreview, MediaPreviewOptions } from "../media-library-contract";
import { readSpeechSlice, type SpeechRange, type SpeechSlice } from "../speech-slice";
import { speechFile, speechResponse } from "../speech-slice-test-fixture";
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

type Preview = ApiResult<MediaPreview>;
const PICTURE = { originUs: "0", endUs: "10000000" };
/** The API's answer: whether the source can be heard only when that was asked for. */
const links = (
  call: number,
  options: MediaPreviewOptions | undefined,
  change: Partial<MediaPreview> = {},
): Preview => {
  const none = { available: false, url: null };
  return ok({
    expiresInSeconds: 900,
    frameRate: null,
    image: none,
    proxy: { available: true, url: `https://media.test/proxy-${call}.mp4` },
    poster: none,
    sprite: { ...none, layout: null },
    ...(options?.speechAudio ? { speechAudio: { available: true, picture: PICTURE } } : {}),
    ...change,
  });
};

const sliceOf = (range: SpeechRange) => readSpeechSlice(speechResponse(speechFile(range)), range);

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
  preview?: (call: number, options: MediaPreviewOptions | undefined) => Preview | Promise<Preview>;
  speech?: (
    range: SpeechRange,
    call: number,
    signal: AbortSignal | undefined,
  ) => ApiResult<SpeechSlice> | Promise<ApiResult<SpeechSlice>>;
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
    previews: [] as { media: string; speech: boolean }[],
    speech: [] as SpeechRange[],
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
      media: {
        ...base.media,
        getMediaPreview: async (_project, media, options) => {
          calls.previews.push({ media, speech: options?.speechAudio === true });
          return (
            (await script.preview?.(calls.previews.length, options)) ??
            links(calls.previews.length, options)
          );
        },
        getSpeechSlice: async (_project, _media, range, options) => {
          calls.speech.push(range);
          return (
            script.speech?.(range, calls.speech.length, options?.signal) ??
            ok((await sliceOf(range))!)
          );
        },
      },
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

interface Playback {
  /** Every play and pause of a media element, in order: "play AUDIO", "pause VIDEO". */
  log: string[];
  /** Set to make the browser refuse sound until the user acts. */
  blocked: boolean;
  /** The files that a player can still open. */
  files: Map<string, Blob>;
  /** Cleared for a browser that does not say which frames it shows. */
  reports: boolean;
}
/** Who asked for the next frame of the picture. */
const frames = new Map<number, VideoFrameRequestCallback>();
let presented = 0;
/** The time that the player sees. It goes on only when the media do, however slow the test is. */
let now = 0;

/** Replaces the media playback that the test DOM does not have. Nothing is loaded until `load`. */
async function withPlayback(run: (playback: Playback) => Promise<void>) {
  const prototype = window.HTMLMediaElement.prototype as unknown as HTMLMediaElement;
  const names = [
    ...(["play", "pause", "paused", "readyState", "duration", "seeking", "ended"] as const),
    ...(["requestVideoFrameCallback", "cancelVideoFrameCallback"] as const),
  ];
  const original = names.map((name) => Object.getOwnPropertyDescriptor(prototype, name));
  const playback: Playback = { log: [], blocked: false, files: new Map(), reports: true };
  frames.clear();
  let asked = 0;
  const { createObjectURL, revokeObjectURL } = URL;
  const clock = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  let created = 0;
  URL.createObjectURL = (file) => {
    const url = `blob:test/${++created}`;
    playback.files.set(url, file as Blob);
    return url;
  };
  URL.revokeObjectURL = (url) => void playback.files.delete(url);
  const playing = new WeakSet<object>();
  const value = (get: (this: HTMLMediaElement) => unknown) => ({ get, configurable: true });
  Object.defineProperties(prototype, {
    play: {
      configurable: true,
      async value(this: HTMLMediaElement) {
        playback.log.push(`play ${this.tagName}`);
        if (playback.blocked && this.tagName === "AUDIO")
          throw Object.assign(new Error("blocked"), { name: "NotAllowedError" });
        playing.add(this);
      },
    },
    pause: {
      configurable: true,
      value(this: HTMLMediaElement) {
        if (playing.delete(this)) playback.log.push(`pause ${this.tagName}`);
      },
    },
    paused: value(function () {
      return !playing.has(this);
    }),
    readyState: value(function () {
      return this.dataset["loaded"] === this.src ? 4 : 0;
    }),
    duration: value(function () {
      return this.tagName === "AUDIO" ? (playback.files.get(this.src)!.size - 44) / 32_000 : 10;
    }),
    seeking: value(() => false),
    ended: value(function () {
      return this.dataset["ended"] === this.src;
    }),
    requestVideoFrameCallback: value(() =>
      playback.reports
        ? (callback: VideoFrameRequestCallback) => (frames.set(++asked, callback), asked)
        : undefined,
    ),
    cancelVideoFrameCallback: value(() => (handle: number) => void frames.delete(handle)),
  });
  try {
    await run(playback);
  } finally {
    cleanup();
    assert.equal(playback.files.size, 0, "every file is given back");
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    if (clock) Object.defineProperty(performance, "now", clock);
    else Reflect.deleteProperty(performance, "now");
    names.forEach((name, index) => {
      if (original[index]) Object.defineProperty(prototype, name, original[index]);
      else Reflect.deleteProperty(prototype, name);
    });
  }
}
const picture = (name = "Source preview") =>
  screen.findByLabelText(name) as unknown as Promise<HTMLVideoElement>;
const sound = () => document.querySelector("audio")!;
/** Waits for the file of a cut. */
const speech = async () => {
  await waitFor(() => assert.match(sound()?.src ?? "", /^blob:/));
  return sound();
};
/** The sound reaches its own end. */
const finishSound = () =>
  act(async () => {
    sound().currentTime = sound().duration;
    sound().dataset["ended"] = sound().src;
    sound().dispatchEvent(new window.Event("ended") as unknown as Event);
  });
/** Lets one element, or both, finish loading its current link, and the picture move if it plays. */
async function load(...elements: HTMLMediaElement[]) {
  await act(async () => {
    for (const element of elements) {
      element.dataset["loaded"] = element.src;
      element.dispatchEvent(new window.Event("loadedmetadata") as unknown as Event);
    }
  });
  const video = document.querySelector("video");
  // The frame on which the picture was placed.
  if (video?.paused && video.readyState) await act(async () => showsFrame(video));
  await pictureMoves();
}
/** The sound of a cut waits for this: the picture shows a new frame, and then one more. */
const pictureMoves = async () => {
  const video = document.querySelector("video");
  if (!video || video.paused || !sound()?.src) return;
  await act(async () => {
    showsFrame(video);
    now += 45;
    video.currentTime += 0.045;
    showsFrame(video);
  });
  // The picture waits in turn until the sound is really heard.
  if (sound().paused) return;
  await act(async () => {
    // It starts behind the picture, and then they go on together.
    const step = sound().currentTime ? 0.045 : 0.02;
    now += 20;
    sound().currentTime += step;
    sound().dispatchEvent(new window.Event("timeupdate") as unknown as Event);
  });
};
function showsFrame({ currentTime }: HTMLVideoElement) {
  const callbacks = [...frames.values()];
  frames.clear();
  for (const callback of callbacks)
    callback(0, {
      mediaTime: Math.floor(currentTime * 30 + 0.001) / 30,
      presentedFrames: ++presented,
    } as VideoFrameCallbackMetadata);
}
/** Where the picture is, without that first move. */
const place = async () => Math.floor((await picture()).currentTime * 10) / 10;
const time = () => document.querySelector("[data-current-time]")?.textContent;
const playheadAt = () =>
  document.querySelector<HTMLElement>(".will-change-transform:has(> .bg-timeline-playhead)")!.style
    .transform;
const playing = (log: readonly string[]) =>
  ["AUDIO", "VIDEO"].filter(
    (tag) => log.filter((entry) => entry.endsWith(tag)).at(-1) === `play ${tag}`,
  );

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

const WORDS = {
  en: {
    preview: "Preview cut 2",
    stop: "Stop the preview of cut 2",
    retry: "Retry cut 2",
    video: "Source preview",
    pause: "Pause",
    label: "Source speech · mono · before edits",
    loading: "Loading the source speech…",
    blocked: /browser blocked the sound/,
    unavailable: /source speech of this video is not available/,
    unverified: /timing of this video's preview is not checked yet/,
    uncovered: /picture of this video does not cover this whole cut/,
    noFrames: /does not report when it shows a picture.*then Retry/,
  },
  ar: {
    preview: "معاينة الجزء 2",
    stop: "إيقاف معاينة الجزء 2",
    retry: "إعادة المحاولة للجزء 2",
    video: "معاينة المصدر",
    pause: "إيقاف مؤقت",
    label: "كلام المصدر · أحادي · قبل التعديل",
    loading: "جارٍ تحميل كلام المصدر…",
    blocked: /منع المتصفح الصوت/,
    unavailable: /كلام المصدر لهذا الفيديو غير متاح/,
    unverified: /لم يُتحقَّق بعد من توقيت معاينة هذا الفيديو/,
    uncovered: /لا تغطي صورة هذا الفيديو هذا الجزء كاملًا/,
    noFrames: /لا يبلّغ هذا المتصفح عن وقت عرض الصورة.*إعادة المحاولة/,
  },
} as const;
const stageLabel = () => document.querySelector("[data-preview-label]")?.textContent;

for (const language of ["en", "ar"] as const) {
  const words = WORDS[language];

  test(`a cut plays the source picture with its speech and stops at its end (${language})`, () =>
    withPlayback(async ({ log, files }) => {
      const { calls, panel } = await review({ language });
      const row = await panel.findByRole("button", { name: words.preview });
      assert.deepEqual(
        calls.previews.filter(({ speech }) => speech),
        [],
        "asked on review only",
      );
      assert.deepEqual(calls.speech, []);
      assert.ok(!sound());
      row.focus();
      fireEvent.click(row);
      assert.equal(row.getAttribute("aria-label"), words.stop);
      assert.equal(
        document.getElementById(row.getAttribute("aria-describedby")!)!.textContent,
        words.loading,
      );
      const video = await picture(words.video);
      assert.deepEqual(calls.previews.at(-1), { media: LIVE_MEDIA, speech: true });
      const { size, type } = files.get((await speech()).src)!;
      assert.deepEqual([size, type], [44 + 16_000, "audio/wav"], "half a second and no more");
      assert.deepEqual(calls.speech, [{ startUs: "5000000", endUs: "5500000" }]);
      await load(video);
      assert.deepEqual(log, [], "the picture waits for the sound");
      await load(sound());
      assert.deepEqual([video.currentTime, sound().currentTime], [5.045, 0.02]);
      assert.deepEqual(
        log,
        ["play VIDEO", "play AUDIO", "pause VIDEO", "play VIDEO"],
        "the sound waits for the picture, and the picture for the device of the sound",
      );
      assert.deepEqual([video.muted, sound().muted], [true, false]);
      assert.equal(stageLabel(), words.label);
      assert.ok(panel.getByText(words.label));
      assert.ok(screen.getByRole("button", { name: words.pause }));
      assert.ok(document.activeElement === row);

      const [playhead, written] = [playheadAt(), time()];
      await pictureMoves();
      assert.notEqual(playheadAt(), playhead, "the playhead goes on with the sound");
      assert.equal(time(), written, "the written time is drawn when the cut is over");
      await finishSound();
      // The end of the sound put the picture on its last frame.
      await act(async () => showsFrame(video));
      await panel.findByRole("button", { name: words.preview });
      assert.equal(time(), "00:00:05:15");
      assert.deepEqual(playing(log), []);
      assert.ok(document.activeElement === row, "focus stays on the control");
      // A browser that is late with its own state starts the picture again.
      await video.play();
      fireEvent.play(video);
      assert.deepEqual(playing(log), []);
      assert.equal(panel.queryByRole("alert"), null);
      assert.equal(row.closest("[dir]")!.getAttribute("dir"), language === "ar" ? "rtl" : "ltr");
    }));

  test(`blocked sound is said and played by the same control (${language})`, () =>
    withPlayback(async (playback) => {
      const { calls, panel } = await review({ language });
      const row = await panel.findByRole("button", { name: words.preview });
      row.focus();
      playback.blocked = true;
      fireEvent.click(row);
      await load(await picture(words.video), await speech());
      assert.match((await panel.findByRole("alert")).textContent!, words.blocked);
      assert.equal(playback.log.at(-1), "pause VIDEO", "the picture does not go on alone");
      assert.equal(row.getAttribute("aria-label"), words.retry);
      assert.ok(document.activeElement === row);

      playback.blocked = false;
      playback.log.length = 0;
      const requests = calls.previews.length;
      fireEvent.click(row);
      assert.deepEqual(
        playback.log.slice(0, 3),
        ["play AUDIO", "pause AUDIO", "play VIDEO"],
        "both are asked inside the action, and the sound then waits for the picture",
      );
      await pictureMoves();
      assert.deepEqual(playing(playback.log), ["AUDIO", "VIDEO"]);
      await waitFor(() => assert.equal(row.getAttribute("aria-label"), words.stop));
      assert.equal(panel.queryByRole("alert"), null);
      assert.equal(calls.previews.length, requests);
      assert.ok(document.activeElement === row);
    }));

  test(`a browser that does not report frames is told so, and can retry (${language})`, () =>
    withPlayback(async (playback) => {
      playback.reports = false;
      const { panel } = await review({ language });
      const row = await panel.findByRole("button", { name: words.preview });
      row.focus();
      fireEvent.click(row);
      await load(await picture(words.video));
      assert.match((await panel.findByRole("alert")).textContent!, words.noFrames);
      assert.match(document.querySelector("[data-audition-status]")!.textContent!, words.noFrames);
      assert.deepEqual(playback.log, [], "never heard without the picture");
      assert.equal(playback.files.size, 0, "its sound is given back");
      assert.equal(row.getAttribute("aria-label"), words.retry);
      assert.ok(document.activeElement === row);

      // Another browser would report them. Here the same one does.
      playback.reports = true;
      fireEvent.click(row);
      await load(await picture(words.video), await speech());
      assert.deepEqual(playing(playback.log), ["AUDIO", "VIDEO"]);
      assert.equal(panel.queryByRole("alert"), null);
      assert.ok(document.activeElement === row);
    }));

  for (const [state, answer, text, again] of [
    ["missing", { available: false, picture: null }, words.unavailable, true],
    ["not proven to fit its picture", { available: true, picture: null }, words.unverified, true],
    [
      "longer than its picture",
      { available: true, picture: { ...PICTURE, endUs: "5499999" } },
      words.uncovered,
      false,
    ],
    [
      "earlier than its picture",
      { available: true, picture: { ...PICTURE, originUs: "5000001" } },
      words.uncovered,
      false,
    ],
  ] as const)
    test(`source speech that is ${state} is said, never played as silence (${language})`, () =>
      withPlayback(async ({ log }) => {
        let refused = true;
        const { calls, panel } = await review({
          language,
          preview: (call, options) =>
            links(call, options, refused && options?.speechAudio ? { speechAudio: answer } : {}),
        });
        const row = await panel.findByRole("button", { name: words.preview });
        row.focus();
        fireEvent.click(row);
        assert.match((await panel.findByRole("alert")).textContent!, text);
        await load(await picture(words.video));
        assert.deepEqual([log, calls.speech], [[], []]);
        assert.equal(row.getAttribute("aria-label"), again ? words.retry : words.preview);
        assert.match(document.querySelector("[data-audition-status]")!.textContent!, text);
        assert.ok(document.activeElement === row);
        if (!again) return;

        // Another inspection can prove it later. The links of the first answer are not old yet.
        refused = false;
        fireEvent.click(row);
        await load(await picture(words.video), await speech());
        assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
        assert.ok(document.activeElement === row);
      }));
}

test("a source whose picture starts later is shown at the source time of its speech", () =>
  withPlayback(async ({ log }) => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const { calls, panel } = await review({
      preview: (call, options) =>
        links(
          call,
          options,
          options?.speechAudio
            ? { speechAudio: { available: true, picture: { ...PICTURE, originUs: "500000" } } }
            : {},
        ),
      speech: async (range) => {
        await arrived;
        const data = await sliceOf(range);
        assert.ok(data);
        return { ok: true, data };
      },
    });
    fireEvent.click(await panel.findByRole("button", { name: "Preview cut 2" }));
    await load(await picture());
    assert.equal(await place(), 4.5, "also while the sound is loading");
    arrive();
    await load(await speech());
    assert.deepEqual(calls.speech, [{ startUs: "5000000", endUs: "5500000" }]);
    assert.deepEqual([await place(), sound().currentTime], [4.5, 0.02]);
    // The event for the metadata can come after the cut has used them.
    await load(await picture());
    assert.equal(await place(), 4.5);
    assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
    assert.equal(time(), "00:00:05:00");
  }));

test("a cut that is longer than one answer is refused without a request", () =>
  withPlayback(async () => {
    const long = { startUs: "0", endUs: "300000001" };
    const { calls, panel } = await review({
      read: async () => ok(saved("a", [{ ...whole, outPoint: "400000000" }])),
      propose: (clip, paddingUs) =>
        ok(
          proposalFor(clip, paddingUs, {
            cuts: [{ ...CUTS[0]!, timeline: long, source: long, silence: long }],
          }),
        ),
    });
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    const requests = calls.previews.length;
    fireEvent.click(row);
    assert.match((await panel.findByRole("alert")).textContent!, /longer than 5 minutes/);
    assert.deepEqual([calls.previews.length, calls.speech], [requests, []]);
  }));

for (const [state, leave] of [
  [
    "is hidden",
    () => {
      const before = document.visibilityState;
      Object.assign(document, { visibilityState: "hidden" });
      document.dispatchEvent(new window.Event("visibilitychange") as unknown as Event);
      Object.assign(document, { visibilityState: before });
    },
  ],
  ["is left", () => void window.dispatchEvent(new window.Event("pagehide") as unknown as Event)],
] as const)
  test(`a cut stops when the page ${state}, and plays again only on request`, () =>
    withPlayback(async ({ log, files }) => {
      const signals: (AbortSignal | undefined)[] = [];
      let answer!: () => void;
      const { panel } = await review({
        speech: (range, call, signal) => {
          signals.push(signal);
          return call === 1
            ? new Promise((resolve) => {
                answer = () => void sliceOf(range).then((slice) => resolve(ok(slice!)));
              })
            : sliceOf(range).then((slice) => ok(slice!));
        },
      });
      const row = await panel.findByRole("button", { name: "Preview cut 1" });
      // While its sound is on the way.
      fireEvent.click(row);
      await waitFor(() => assert.equal(signals.length, 1));
      act(leave);
      assert.equal(signals[0]?.aborted, true);
      assert.equal(row.textContent, "Preview");
      await act(async () => answer());
      assert.deepEqual([files.size, log], [0, []]);
      // While it plays.
      fireEvent.click(row);
      await load(await picture(), await speech());
      assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
      act(leave);
      assert.deepEqual(playing(log), []);
      assert.equal(files.size, 0);
      assert.equal(row.textContent, "Preview");
      log.length = 0;
      await act(async () => undefined);
      assert.deepEqual(log, []);
      fireEvent.click(row);
      await load(await picture(), await speech());
      assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
    }));

test("a playing cut is stopped from its own row, and only one cut plays", () =>
  withPlayback(async ({ log }) => {
    const { calls, panel } = await review();
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    row.focus();
    fireEvent.click(row);
    // Stopping while the links or the media still load must not start it later.
    fireEvent.click(panel.getByRole("button", { name: "Stop the preview of cut 1" }));
    await act(async () => undefined);
    assert.ok(!sound());
    fireEvent.click(row);
    const video = await picture();
    fireEvent.click(row);
    await load(video);
    assert.equal(sound().getAttribute("src"), null);
    assert.equal(row.textContent, "Preview");
    assert.deepEqual(log, []);

    const requests = calls.previews.length;
    const start = async () => {
      fireEvent.click(row);
      await load(await picture(), await speech());
      assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
    };
    await start();
    const element = sound(),
      first = element.src;
    assert.equal(row.textContent, "Stop");
    fireEvent.click(panel.getByRole("button", { name: "Preview cut 2" }));
    assert.deepEqual(playing(log), [], "the first cut is over at once");
    assert.ok(await panel.findByRole("button", { name: "Stop the preview of cut 2" }));
    assert.equal(row.textContent, "Preview");
    await load(await picture(), await speech());
    assert.equal(await place(), 5);
    assert.ok(sound() === element && sound().src !== first, "one element, a file for each cut");
    assert.equal(calls.previews.length, requests, "the links are used until they are old");
    assert.equal(calls.speech.at(-1)?.startUs, "5000000", "the speech is authorized each time");

    await start();
    fireEvent.click(row);
    assert.deepEqual(playing(log), [], "stopped at once");
    assert.equal(row.textContent, "Preview");
    assert.ok(document.activeElement === row, "focus stays on the control");

    // The player's own controls end the preview too.
    for (const [control, expected] of [
      ["Pause", "00:00:02:00"],
      ["Next frame", "00:00:02:01"],
    ] as const) {
      await start();
      await screen.findByRole("button", { name: "Pause" });
      fireEvent.click(screen.getByRole("button", { name: control }));
      assert.deepEqual(playing(log), []);
      assert.equal(row.textContent, "Preview");
      assert.equal(time(), expected);
    }

    // Another proposal takes the row away, and with it the only stop control in the panel.
    await start();
    await screen.findByRole("button", { name: "Pause" });
    setPadding(panel, "250000");
    await screen.findByRole("button", { name: "Play" });
    assert.deepEqual(playing(log), []);
    await panel.findByRole("button", { name: "Preview cut 1" });
  }));

test("rapid presses on two cuts play only the last one", () =>
  withPlayback(async ({ log }) => {
    const answers: ((preview: Preview) => void)[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const { calls, panel } = await review({
      preview: (call, options) =>
        options?.speechAudio
          ? new Promise((resolve) => {
              signals.push(options.signal);
              answers.push(() => resolve(links(call, options)));
            })
          : links(call, options),
    });
    fireEvent.click(await panel.findByRole("button", { name: "Preview cut 1" }));
    fireEvent.click(panel.getByRole("button", { name: "Preview cut 3" }));
    assert.deepEqual(
      signals.map((signal) => signal?.aborted),
      [true, false],
    );
    // The older answer comes last.
    await act(async () => answers[1]!(undefined as never));
    await act(async () => answers[0]!(undefined as never));
    await load(await picture(), await speech());
    assert.equal(await place(), 8);
    assert.deepEqual(calls.speech, [{ startUs: "8000000", endUs: "8250000" }]);
    assert.deepEqual(log.slice(0, 2), ["play VIDEO", "play AUDIO"]);
    assert.ok(panel.getByRole("button", { name: "Stop the preview of cut 3" }));
  }));

test("a cut that does not match its source is refused without a request", () =>
  withPlayback(async ({ log }) => {
    const { calls, panel } = await review({
      propose: (clip, paddingUs) =>
        ok(
          proposalFor(clip, paddingUs, {
            cuts: [{ ...CUTS[0]!, source: { startUs: "2000000", endUs: "5000000" } }],
          }),
        ),
    });
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    const requests = calls.previews.length;
    fireEvent.click(row);
    assert.match(
      (await panel.findByRole("alert")).textContent!,
      /does not match one part of its source/,
    );
    assert.equal(calls.previews.length, requests);
    assert.ok(!sound());
    assert.deepEqual(log, []);
  }));

test("a link that fails while it plays is reported, and Retry asks for new links", () =>
  withPlayback(async ({ log }) => {
    const { calls, panel } = await review();
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    fireEvent.click(row);
    await load(await picture(), await speech());
    assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
    const requests = calls.previews.length;
    act(() => void sound().dispatchEvent(new window.Event("error") as unknown as Event));
    assert.deepEqual(playing(log), []);
    assert.match((await panel.findByRole("alert")).textContent!, /preview could not be loaded/);
    assert.ok(screen.getByText("The preview link expired or failed. Load it again."));
    assert.equal(row.textContent, "Retry");
    fireEvent.click(row);
    await load(await picture(), await speech());
    assert.equal(calls.previews.length, requests + 1);
    assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
  }));

test("links that are about to expire are authorized again before the next cut", (t) =>
  withPlayback(async () => {
    const { calls, panel } = await review();
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    fireEvent.click(row);
    await load(await picture(), await speech());
    fireEvent.click(row);
    const requests = calls.previews.length;
    const before = (await picture()).src;
    const now = Date.now();
    t.mock.method(Date, "now", () => now + 800_000);
    fireEvent.click(row);
    await speech();
    assert.notEqual((await picture()).src, before);
    assert.equal(calls.previews.length, requests + 1);
  }));

test("mute silences the source speech and says so", () =>
  withPlayback(async () => {
    const { panel } = await review();
    fireEvent.click(await panel.findByRole("button", { name: "Preview cut 1" }));
    await load(await picture(), await speech());
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    assert.equal(sound().muted, true);
    assert.ok(screen.getByText("The preview is muted, so this cut makes no sound."));
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    assert.equal(sound().muted, false);
    fireEvent.change(screen.getByLabelText("Volume"), { target: { value: "30" } });
    assert.equal(sound().volume, 0.3);
  }));

test("leaving the editor stops the sound", () =>
  withPlayback(async ({ log }) => {
    const { panel } = await review();
    fireEvent.click(await panel.findByRole("button", { name: "Preview cut 1" }));
    await load(await picture(), await speech());
    assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
    cleanup();
    assert.deepEqual(playing(log), []);
  }));

test("the ordinary source preview loads and plays without asking for the speech", () =>
  withPlayback(async ({ log }) => {
    const { calls } = await review();
    fireEvent.click(screen.getByRole("radio", { name: "Source" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load source preview" }));
    const video = await picture();
    await load(video);
    assert.equal(stageLabel(), "Source");
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => assert.deepEqual(log, ["play VIDEO"]));
    assert.equal(video.muted, false);
    assert.equal(sound().getAttribute("src"), null);
    assert.deepEqual(calls.speech, []);
    video.currentTime = 1;
    await waitFor(() => assert.equal(time(), "00:00:01:00"));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => assert.deepEqual(playing(log), []));
    assert.ok(calls.previews.every(({ speech }) => !speech));
  }));

test("a source that cannot be loaded is reported in the panel", async () => {
  const { panel } = await review({
    preview: () => ({ ok: false, status: 500, message: "" }),
  });
  fireEvent.click(await panel.findByRole("button", { name: "Preview cut 1" }));
  assert.match((await panel.findByRole("alert")).textContent!, /preview could not be loaded/);
  assert.ok(panel.getByRole("button", { name: "Retry cut 1" }));
});

test("speech that cannot be loaded is reported, and Retry asks for everything again", () =>
  withPlayback(async ({ log }) => {
    const statuses = [500, 404];
    const { calls, panel } = await review({
      speech: async (range) => {
        const status = statuses.shift();
        return status === undefined
          ? ok((await sliceOf(range))!)
          : { ok: false, status, message: "PROJECT_SERVICE_UNAVAILABLE" };
      },
    });
    const row = await panel.findByRole("button", { name: "Preview cut 1" });
    fireEvent.click(row);
    assert.match((await panel.findByRole("alert")).textContent!, /preview could not be loaded/);
    assert.ok(screen.getByText("The Project service is unavailable."));
    const requests = calls.previews.length;
    fireEvent.click(row);
    await waitFor(() =>
      assert.match(panel.getByRole("alert").textContent!, /source speech of this video is not/),
    );
    assert.equal(calls.previews.length, requests + 1);
    assert.deepEqual(log, []);
    fireEvent.click(row);
    await load(await picture(), await speech());
    assert.deepEqual(playing(log), ["AUDIO", "VIDEO"]);
  }));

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
