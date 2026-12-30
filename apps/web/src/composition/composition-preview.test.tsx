import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, before, beforeEach, mock, test, type TestContext } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { EditorApi, EditorTimeline } from "../editor-contract";
import type { MediaLibraryApi } from "../media-library-contract";
import type { ApiResult, ProjectApi } from "../project-contract";
import { ManualEditor } from "../presentation/manual-editor";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { liveTransports } from "../live-transports-test-fixture";
import { createLiveWorkspace } from "./live-capabilities";

// happy-dom has no media playback; the Player only needs the calls to exist.
const media = (window as unknown as { HTMLMediaElement: { prototype: object } }).HTMLMediaElement;
Object.defineProperties(media.prototype, {
  play: { value: async () => undefined, configurable: true },
  pause: { value: () => undefined, configurable: true },
  load: { value: () => undefined, configurable: true },
});

// The first load of Remotion can take seconds on a busy machine; the tests time what follows it.
before(async () => {
  await Promise.all([
    import("@remotion/player"),
    import("@editagent/composition/react"),
    import("@editagent/composition"),
  ]);
});

function setVisibility(state: "visible" | "hidden") {
  (document as { visibilityState: string }).visibilityState = state;
  document.dispatchEvent(new Event("visibilitychange"));
}
beforeEach(() => setVisibility("visible"));
afterEach(() => {
  mock.timers.reset();
  cleanup();
});

const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const PROJECT = id(1);
const TIMELINE = id(2);
const SOURCE = id(4);

/** A canonical snapshot, as the API returns it: one video, and a caption in its second second. */
function saved(sha: string, caption = "Second one"): EditorTimeline {
  const clip = (n: number, track: number, kind: "video" | "caption", start: string) => ({
    id: id(n),
    trackId: id(track),
    kind,
    inPoint: "0",
    outPoint: kind === "video" ? "3000000" : "1000000",
    timelineStartUs: start,
    sourceId: kind === "video" ? SOURCE : null,
    text: kind === "video" ? null : caption,
    componentId: null,
    opacity: 1,
    volumeDb: 0,
    effects: [],
  });
  const track = (n: number, kind: "video" | "caption", start: string) => ({
    id: id(n),
    timelineId: TIMELINE,
    kind,
    clips: [clip(n + 10, n, kind, start)],
    transitions: [],
  });
  const timeline = {
    id: TIMELINE,
    projectId: PROJECT,
    createdAt: "0",
    composition: {
      width: 640,
      height: 360,
      durationUs: "3000000",
      frameRate: { numerator: "30", denominator: "1" },
    },
    sources: [{ id: SOURCE, kind: "video", durationUs: "3000000" }],
    tracks: [track(20, "video", "0"), track(21, "caption", "1000000")],
  };
  return { stateSha256: sha.repeat(64), timeline };
}

type Preview = Awaited<ReturnType<MediaLibraryApi["getMediaPreview"]>>;
const link = (n: number, available = true): Preview =>
  ({
    ok: true,
    data: {
      expiresInSeconds: 900,
      proxy: { available, url: available ? `https://storage.test/proxy-${n}?sig=secret` : null },
      poster: { available: false, url: null },
      sprite: { available: false, url: null },
    },
  }) as unknown as Preview;

function open(previews: (call: number) => Preview, first = saved("a")) {
  const server = { current: { ok: true, data: first } as ApiResult<EditorTimeline>, reads: 0 };
  const asked: string[][] = [];
  const ok = <T,>(data: T) => (async () => ({ ok: true, data })) as never;
  const editor = {
    create: ok(null),
    read: async () => {
      server.reads += 1;
      return server.current;
    },
    edit: ok(null),
    render: ok(null),
    job: ok(null),
    cancel: ok(null),
    download: ok(null),
  } as EditorApi;
  const workspace = createLiveWorkspace({
    ...liveTransports(),
    projects: {
      listProjects: ok([{ id: PROJECT, name: "Launch", role: "owner" }]),
    } as unknown as ProjectApi,
    media: {
      listMedia: ok([]),
      getMediaPreview: async (project, source) => {
        asked.push([project, source]);
        return previews(asked.length);
      },
      getSpeechSlice: async () => assert.fail("the composition is silent"),
    },
    editor,
    loadAnalysis: async () => ({ ok: false, status: 404, message: "Analysis is not available." }),
  });
  render(
    <WorkspaceProvider capabilities={workspace}>
      <ManualEditor projectId={PROJECT} initialTimelineId={TIMELINE} />
    </WorkspaceProvider>,
  );
  return { server, asked };
}

const canvas = () => screen.findByRole("img", { name: "Composition preview" });
const video = async () => {
  const element = (await canvas()).querySelector("video");
  assert.ok(element);
  return element;
};
const shownVersion = () =>
  document
    .querySelector("[data-preview-state-sha256]")
    ?.getAttribute("data-preview-state-sha256")
    ?.slice(0, 1);
const stage = () => within(screen.getByRole("region", { name: "Preview" }));

test("the live preview opens on the composition and loads it only through signed links", async () => {
  const { asked } = open(link);
  assert.match((await video()).src, /^https:\/\/storage\.test\/proxy-1\?sig=secret/);
  assert.deepEqual(asked, [[PROJECT, SOURCE]]);
  assert.equal(
    (screen.getByRole("radio", { name: "Composition preview" }) as HTMLInputElement).disabled,
    false,
  );
  const player = await canvas();
  assert.equal(player.getAttribute("dir"), "ltr");
  assert.equal(player.querySelectorAll("audio").length, 0);
  assert.equal((await video()).muted, true);
  // Nothing plays until the user asks.
  assert.ok(stage().getByRole("button", { name: "Play" }));
});

test("the transport and its keys drive the Player", async () => {
  open(link);
  const player = await canvas();
  assert.equal(player.textContent?.includes("Second one"), false);
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" });
  fireEvent.keyDown(scrubber, { key: "End" });
  fireEvent.keyDown(scrubber, { key: "Home" });
  for (let step = 0; step < 4; step += 1)
    fireEvent.keyDown(document.body, { key: ">", code: "Period", shiftKey: true });
  await waitFor(() => assert.ok(player.textContent?.includes("Second one")));
  assert.match(stage().getByRole("toolbar").textContent ?? "", /00:00:01:10/);
  fireEvent.keyDown(document.body, { key: " " });
  assert.ok(await stage().findByRole("button", { name: "Pause" }));
  fireEvent.keyDown(document.body, { key: " " });
  assert.ok(await stage().findByRole("button", { name: "Play" }));
});

test("a paused preview can rest on its last frame and step back from it", async () => {
  open(link);
  await canvas();
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" }) as HTMLInputElement;
  fireEvent.keyDown(scrubber, { key: "End" });
  assert.equal(scrubber.value, "90");
  fireEvent.keyDown(scrubber, { key: "ArrowLeft" });
  assert.equal(scrubber.value, "89");
  fireEvent.keyDown(scrubber, { key: "ArrowLeft" });
  assert.equal(scrubber.value, "88");
});

test("a still picture is drawn from its own signed link", async () => {
  const first = saved("a");
  Object.assign(first.timeline, {
    sources: [{ id: SOURCE, kind: "image", durationUs: "3000000" }],
  });
  const absent = { available: false, url: null };
  const picture = (n: number, available = true) =>
    ({
      ok: true,
      data: {
        expiresInSeconds: 900,
        frameRate: null,
        image: available
          ? { available, url: `https://storage.test/still-${n}?sig=secret` }
          : absent,
        proxy: absent,
        poster: absent,
        sprite: { ...absent, layout: null },
      },
    }) as Preview;
  // The media route has not validated the picture at first.
  const { asked } = open((call) => picture(call, call > 1), first);
  await screen.findByText("A source in this timeline has no playable preview yet.");
  fireEvent.click(stage().getByRole("button", { name: "Retry" }));
  const still = async () => {
    const element = (await canvas()).querySelector("img");
    assert.ok(element);
    return element;
  };
  await waitFor(async () =>
    assert.equal((await still()).src, "https://storage.test/still-2?sig=secret"),
  );
  assert.equal((await canvas()).querySelector("video"), null);
  // The preview is one named image; the still in it is not a second one without a name.
  assert.equal((await still()).getAttribute("alt"), "");
  assert.deepEqual(within(await canvas()).queryAllByRole("img"), []);
  assert.equal((await canvas()).getAttribute("aria-label"), "Composition preview");
  assert.deepEqual(asked.at(-1), [PROJECT, SOURCE]);
  // A link that stops working is replaced once, like the link of a video.
  const failLink = async () => {
    const element = await still();
    await act(async () => void element.dispatchEvent(new Event("error")));
  };
  await failLink();
  await waitFor(async () => assert.match((await still()).src, /still-3/));
  await failLink();
  const alert = await stage().findByRole("alert");
  assert.equal(alert.textContent, "The composition preview could not be loaded.");
  assert.equal(document.body.innerHTML.includes("sig=secret"), false);
});

test("a source without a proxy, a refused link and a bad timeline each say what happened", async () => {
  const { asked } = open((call) =>
    call === 1
      ? link(call, false)
      : call === 2
        ? { ok: false, status: 503, message: "MEDIA_STORAGE_UNAVAILABLE" }
        : link(call),
  );
  await screen.findByText("A source in this timeline has no playable preview yet.");
  const play = () => stage().getByRole("button", { name: "Play" }) as HTMLButtonElement;
  assert.equal(play().disabled, true);
  fireEvent.click(stage().getByRole("button", { name: "Retry" }));
  await stage().findByRole("alert");
  fireEvent.click(stage().getByRole("button", { name: "Retry" }));
  await canvas();
  assert.equal(play().disabled, false);
  assert.equal(asked.length, 3);
  cleanup();

  const invalid = saved("a");
  invalid.timeline.tracks[0]!.clips[0]!.sourceId = id(99);
  open(link, invalid);
  await screen.findByText("This timeline cannot be previewed here. Render it to see the result.");
});

test("a link that stops working is replaced once, then reported without its URL", async () => {
  const { asked } = open(link);
  const failLink = async () => {
    const element = await video();
    await act(async () => void element.dispatchEvent(new Event("error")));
  };
  await failLink();
  await waitFor(async () => assert.match((await video()).src, /proxy-2/));
  fireEvent.click(stage().getByRole("button", { name: "Play" }));
  await stage().findByRole("button", { name: "Pause" });
  await failLink();
  const alert = await stage().findByRole("alert");
  const play = stage().getByRole("button", { name: "Play" }) as HTMLButtonElement;
  assert.equal(play.disabled, true);
  assert.equal(alert.textContent, "The composition preview could not be loaded.");
  assert.equal(document.body.innerHTML.includes("sig=secret"), false);
  assert.equal(asked.length, 2);
});

const FONT = id(30);
/** The saved timeline with an English and Arabic caption in an uploaded, English-only font. */
function withFont(sha: string) {
  const version = saved(sha, "Hello \u0645\u0631\u062d\u0628\u0627");
  Object.assign(version.timeline, { fontRolesV1: { captions: FONT } });
  return version;
}
/** Answers the font routes of the site, and stands in for the browser's own font loading. */
function fontServer(t: TestContext, loads: (url: string) => boolean = () => true) {
  const requests: string[] = [];
  const active = new Set<{ family: string; source: string; range: string | undefined }>();
  class TestFontFace {
    readonly range: string | undefined;
    constructor(
      readonly family: string,
      readonly source: string,
      descriptors?: FontFaceDescriptors,
    ) {
      this.range = descriptors?.unicodeRange;
    }
    async load() {
      if (!loads(this.source)) throw new Error(this.source);
      return this;
    }
  }
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const path = String(input);
    const base = `/api/projects/${PROJECT}/fonts`;
    if (!path.startsWith(base)) return Response.json({ ok: false }, { status: 404 });
    requests.push(path);
    const font = path.slice(base.length + 1).replace("/file", "");
    const data =
      path === base
        ? {
            fonts: [
              { id: FONT, scripts: ["Latn"] },
              { id: "inter", scripts: ["Latn", "Cyrl"] },
              { id: "noto-sans-arabic", scripts: ["Arab"] },
            ],
          }
        : {
            url: `https://storage.test/${font}-${requests.length}?sig=secret`,
            expiresInSeconds: 900,
            mimeType: "font/ttf",
            sha256: "f".repeat(64),
          };
    return Response.json({ ok: true, data });
  });
  const previous = {
    FontFace: Object.getOwnPropertyDescriptor(globalThis, "FontFace"),
    fonts: Object.getOwnPropertyDescriptor(document, "fonts"),
  };
  Object.defineProperty(globalThis, "FontFace", { value: TestFontFace, configurable: true });
  Object.defineProperty(document, "fonts", { value: active, configurable: true });
  t.after(() => {
    cleanup();
    for (const [name, target] of [
      ["FontFace", globalThis],
      ["fonts", document],
    ] as const) {
      const descriptor = previous[name];
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else Reflect.deleteProperty(target, name);
    }
  });
  return { requests, active };
}

test("the chosen font and its Arabic fallback load through signed links", async (t) => {
  const { requests, active } = fontServer(t);
  open(link, withFont("a"));
  // The composition stays empty until its text can be drawn.
  await waitFor(async () => assert.ok((await canvas()).querySelector("video")));
  const base = `/api/projects/${PROJECT}/fonts`;
  // The list says which fallback is needed. Fonts without a character to draw are not asked for.
  assert.equal(requests[0], base);
  assert.deepEqual(requests.slice(1).sort(), [
    `${base}/${FONT}/file`,
    `${base}/noto-sans-arabic/file`,
  ]);
  const faces = [...active];
  assert.deepEqual(new Set(faces.map((face) => face.family)), new Set(["ea-captions"]));
  // The browser asks the face that was added last first.
  assert.match(faces.at(-1)!.source, /^url\("https:\/\/storage\.test\/noto-sans-arabic-/);
  assert.match(faces.at(-1)!.range!, /U\+645/);
  assert.match(faces[0]!.source, new RegExp(FONT));
  cleanup();
  assert.equal(active.size, 0);
});

test("a timeline without a chosen font asks for no font", async (t) => {
  const { requests } = fontServer(t);
  open(link);
  await video();
  assert.deepEqual(requests, []);
});

test("a font that does not load is asked for once more, then reported without its URL", async (t) => {
  let broken = true;
  const { requests, active } = fontServer(t, () => !broken);
  open(link, withFont("a"));
  await screen.findByRole("region", { name: "Preview" });
  const alert = await stage().findByRole("alert");
  assert.equal(alert.textContent, "The composition preview could not be loaded.");
  assert.equal(document.body.innerHTML.includes("sig=secret"), false);
  assert.equal(requests.filter((path) => path.endsWith(`${FONT}/file`)).length, 2);
  assert.equal(active.size, 0);
  broken = false;
  fireEvent.click(stage().getByRole("button", { name: "Retry" }));
  await waitFor(async () => assert.ok((await canvas()).querySelector("video")));
  assert.equal(active.size, 2);
});

/** Lets promises settle and React render without moving the fake clock. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise((next) => setImmediate(next));
  });
/** Fake milliseconds until `done`, in small steps; fails after 10 seconds. */
async function elapsed(done: () => boolean) {
  for (let ms = 0; ms <= 10_000; ms += 100) {
    if (done()) return ms;
    await act(async () => mock.timers.tick(100));
    await settle();
  }
  throw new Error("Nothing happened in 10 seconds.");
}

/** The same timeline with a video of another length. */
function savedFor(sha: string, durationUs: string) {
  const version = saved(sha);
  version.timeline.composition.durationUs = durationUs;
  Object.assign(version.timeline, { sources: [{ id: SOURCE, kind: "video", durationUs }] });
  version.timeline.tracks[0]!.clips[0]!.outPoint = durationUs;
  return version;
}

for (const [name, durationUs, frame, end] of [
  ["longer", "4000000", "120", "00:00:04:00"],
  ["shorter", "2000000", "60", "00:00:02:00"],
] as const)
  test(`the transport follows a ${name} saved version while a draft keeps its base`, async () => {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const { server } = open(link);
    await elapsed(() => shownVersion() === "a");
    const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" }) as HTMLInputElement;
    fireEvent.keyDown(scrubber, { key: "End" });
    assert.equal(scrubber.value, "90");
    const start = screen.getByLabelText("Trim start (timeline seconds)") as HTMLInputElement;
    fireEvent.change(start, { target: { value: "0.5" } });
    server.current = { ok: true, data: savedFor("b", durationUs) };
    await elapsed(() => shownVersion() === "b");
    // The playhead never stays behind the end of what the preview shows.
    assert.ok(Number(scrubber.value) <= Number(frame));
    fireEvent.keyDown(scrubber, { key: "End" });
    assert.equal(scrubber.value, frame);
    assert.ok(Number(scrubber.max) >= Number(frame));
    assert.match(scrubber.getAttribute("aria-valuetext")!, new RegExp(`${end} of ${end}`));
    const transport = stage().getByRole("toolbar");
    assert.equal(transport.querySelector("[data-duration]")!.textContent, end);
    assert.equal(transport.querySelector("[data-current-time]")!.textContent, end);
    // The draft and the lanes still belong to the version that the draft started from.
    assert.equal(start.value, "0.5");
    assert.equal(
      screen
        .getByRole("region", { name: "Timeline" })
        .getAttribute("data-timeline-sha256")
        ?.slice(0, 1),
      "a",
    );
    assert.ok(screen.getByRole("alert").textContent?.includes("nothing was overwritten"));
  });

test("a version saved elsewhere reaches the preview within 2 seconds", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { server, asked } = open(link);
  await elapsed(() => shownVersion() === "a");
  // The worst case: the change lands right after a read.
  const reads = server.reads;
  await elapsed(() => server.reads > reads);
  server.current = { ok: true, data: saved("b", "Edited elsewhere") };
  const delay = await elapsed(() => shownVersion() === "b");
  assert.ok(delay < 2000, `took ${delay} ms`);
  assert.equal(screen.queryByRole("alert"), null);
  assert.ok(screen.getAllByText("The saved timeline changed. This is the latest version.").length);
  // The same sources keep their links, so an edit does not reload the video.
  assert.equal(asked.length, 1);
  const scrubber = screen.getByRole("slider", { name: "Timeline scrubber" });
  scrubber.focus();
  for (let step = 0; step < 4; step += 1)
    fireEvent.keyDown(document.body, { key: ">", code: "Period", shiftKey: true });
  await elapsed(() => document.body.textContent!.includes("Edited elsewhere"));
});

test("a draft survives a version saved elsewhere, and the preview still follows it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { server } = open(link);
  await elapsed(() => shownVersion() === "a");
  const start = screen.getByLabelText("Trim start (timeline seconds)") as HTMLInputElement;
  fireEvent.change(start, { target: { value: "0.5" } });
  server.current = { ok: true, data: saved("b") };
  assert.ok((await elapsed(() => shownVersion() === "b")) < 2000);
  assert.equal(start.value, "0.5");
  assert.ok(screen.getByRole("alert").textContent?.includes("nothing was overwritten"));
});

test("failed reads keep the version on screen and slow down", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { server } = open(link);
  await elapsed(() => shownVersion() === "a");
  server.current = { ok: false, status: 503, message: "" };
  const reads = server.reads;
  for (let second = 0; second < 15; second += 1) {
    await act(async () => mock.timers.tick(1000));
    await settle();
  }
  const attempts = server.reads - reads;
  assert.ok(attempts >= 2 && attempts <= 4, `${attempts} reads`);
  assert.equal(shownVersion(), "a");
});

test("a hidden page reads nothing and checks as soon as it is shown again", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { server } = open(link);
  await elapsed(() => shownVersion() === "a");
  setVisibility("hidden");
  const reads = server.reads;
  server.current = { ok: true, data: saved("b") };
  await act(async () => mock.timers.tick(5000));
  await settle();
  assert.equal(server.reads, reads);
  act(() => setVisibility("visible"));
  await settle();
  assert.equal(shownVersion(), "b");
});
