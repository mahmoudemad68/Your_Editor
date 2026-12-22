import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { usePreviewTime } from "../editor/preview-clock";
import { frameAt, frameUs } from "../editor/time";
import { PreferencesProvider } from "../preferences-provider";
import { FramePlayer } from "./frame-player";
import { createPlayerClock, type PlayerClock } from "./player-clock";
import { PROXY_FRAME_RATE } from "./proxy-rate";

afterEach(cleanup);

const frame = (clock: PlayerClock) => Number(frameAt(clock.get(), PROXY_FRAME_RATE));

function load(video: HTMLVideoElement, duration = 2) {
  let paused = true;
  Object.defineProperties(video, {
    readyState: { configurable: true, value: 1 },
    duration: { configurable: true, value: duration },
    paused: { configurable: true, get: () => paused },
    play: {
      configurable: true,
      value: async () => {
        paused = false;
        fireEvent.play(video);
      },
    },
    pause: {
      configurable: true,
      value: () => {
        paused = true;
        fireEvent.pause(video);
      },
    },
  });
  fireEvent.loadedMetadata(video);
}

function Follower({ clock }: { clock: PlayerClock }) {
  return <output>{String(usePreviewTime(clock))}</output>;
}

function setup(language: "en" | "ar" = "en") {
  const clock = createPlayerClock();
  const view = render(
    <StrictMode>
      <PreferencesProvider language={language}>
        <FramePlayer
          clock={clock}
          rate={PROXY_FRAME_RATE}
          src="https://private.test/proxy.mp4"
          label="Clip"
          captions={{
            src: "blob:captions",
            label: "Source captions",
            language: "en",
            shown: false,
            onShownChange: () => {},
          }}
          onError={() => {}}
        />
        <Follower clock={clock} />
      </PreferencesProvider>
    </StrictMode>,
  );
  const video = view.container.querySelector("video")!;
  return { ...view, clock, video, player: video.closest("section")! };
}

test("controls stay disabled until the video loads, then step and label exact frames", () => {
  const { clock, video, container } = setup();
  const next = screen.getByRole("button", { name: "Next frame" });
  assert.equal(next.hasAttribute("disabled"), true);
  assert.ok(screen.getByText("Loading media…"));
  load(video);
  assert.equal(next.hasAttribute("disabled"), false);
  assert.equal(screen.queryByText("Loading media…"), null);
  const shown = () => container.querySelector("[data-current-time]")!.textContent;
  for (let index = 1; index <= 31; index++) {
    fireEvent.click(next);
    assert.equal(frame(clock), index);
  }
  assert.equal(shown(), "00:00:01:01");
  assert.equal(container.querySelector("[data-duration]")!.textContent, "00:00:02:00");
  fireEvent.click(screen.getByRole("button", { name: "Previous frame" }));
  assert.equal(shown(), "00:00:01:00");
  assert.equal(
    screen.getByRole("slider").getAttribute("aria-valuetext"),
    "00:00:01:00 of 00:00:02:00",
  );
  assert.equal(
    container.querySelector("output")!.textContent,
    String(frameUs(30n, PROXY_FRAME_RATE)),
  );
});

test("shortcuts work inside the player, on any keyboard layout, and leave other keys alone", () => {
  const { clock, video, player } = setup();
  // Before loading, keys keep their browser behaviour.
  assert.equal(fireEvent.keyDown(player, { key: ".", code: "Period" }), true);
  load(video);
  assert.equal(fireEvent.keyDown(player, { key: ".", code: "Period" }), false);
  assert.equal(frame(clock), 1);
  // The same physical keys on an Arabic layout.
  fireEvent.keyDown(player, { key: "ز", code: "Period" });
  assert.equal(frame(clock), 2);
  fireEvent.keyDown(player, { key: "و", code: "Comma" });
  assert.equal(frame(clock), 1);
  fireEvent.keyDown(player, { key: ">", code: "Period", shiftKey: true });
  assert.equal(frame(clock), 11);
  fireEvent.keyDown(player, { key: "<", code: "Comma", shiftKey: true });
  fireEvent.keyDown(player, { key: ",", code: "Comma" });
  fireEvent.keyDown(player, { key: ",", code: "Comma" });
  assert.equal(frame(clock), 0);
  for (const modifier of ["ctrlKey", "metaKey", "altKey"])
    assert.equal(fireEvent.keyDown(player, { key: ".", code: "Period", [modifier]: true }), true);
  assert.equal(frame(clock), 0);
  fireEvent.keyDown(document.body, { key: ".", code: "Period" });
  assert.equal(frame(clock), 0, "page-wide keys do not reach the player");
});

test("Space toggles playback once per press and is left to a focused button", () => {
  const { video, player } = setup();
  load(video);
  assert.equal(fireEvent.keyDown(screen.getByRole("slider"), { key: " ", code: "Space" }), false);
  assert.equal(video.paused, false);
  assert.ok(screen.getByRole("button", { name: "Pause" }));
  fireEvent.keyDown(player, { key: " ", code: "Space", repeat: true });
  assert.equal(video.paused, false);
  const pause = screen.getByRole("button", { name: "Pause" });
  assert.equal(fireEvent.keyDown(pause, { key: " ", code: "Space" }), true);
  fireEvent.keyDown(player, { key: ".", code: "Period" });
  assert.equal(video.paused, true, "stepping pauses");
});

test("the scrubber counts frames, and a step is announced once it settles", async () => {
  const { clock, video, container } = setup();
  load(video);
  const slider = screen.getByRole("slider", { name: "Current time" });
  assert.equal(slider.getAttribute("max"), "59");
  fireEvent.change(slider, { target: { value: "17" } });
  assert.equal(frame(clock), 17);
  const status = container.querySelector('[role="status"]')!;
  assert.equal(status.textContent, "");
  fireEvent.click(screen.getByRole("button", { name: "Next frame" }));
  fireEvent.click(screen.getByRole("button", { name: "Next frame" }));
  await waitFor(() => assert.equal(status.textContent, "00:00:00:19"));
});

test("a load that lasts is announced once, politely, and again only for a later wait", async () => {
  const { video, container } = setup();
  const visible = screen.getByText("Loading media…");
  assert.equal(visible.getAttribute("aria-hidden"), "true", "only the status is spoken");
  const regions = container.querySelectorAll('[role="status"], [role="alert"], [aria-live]');
  assert.equal(regions.length, 1, "the region exists before its text, and is the only one");
  const status = regions[0]!;
  assert.equal(status.textContent, "", "a short wait is not announced");
  await waitFor(() => assert.equal(status.textContent, "Loading media…"));
  load(video);
  assert.equal(status.textContent, "");

  fireEvent.keyDown(screen.getByRole("slider"), { key: " ", code: "Space" });
  fireEvent.waiting(video);
  assert.ok(screen.getByText("Loading media…"));
  fireEvent.playing(video);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(status.textContent, "", "short buffering stays silent");
  fireEvent.waiting(video);
  await waitFor(() => assert.equal(status.textContent, "Loading media…"));
});

test("the player says that the preview has no sound, in both languages", () => {
  setup();
  assert.ok(screen.getByText("No audio in this preview."));
  cleanup();
  setup("ar");
  assert.ok(screen.getByText("لا تحتوي هذه المعاينة على صوت."));
});

test("Arabic labels the controls and keeps the time axis left to right", () => {
  const { video } = setup("ar");
  load(video);
  assert.ok(screen.getByRole("button", { name: "الإطار التالي" }));
  assert.equal(
    screen.getByRole("group", { name: "عناصر التحكم في التشغيل" }).getAttribute("dir"),
    "ltr",
  );
});

test("unmounting the player releases the shared clock", () => {
  const clock = createPlayerClock();
  let active = 0;
  const counted: PlayerClock = {
    ...clock,
    subscribe(listener) {
      active++;
      const stop = clock.subscribe(listener);
      return () => {
        active--;
        stop();
      };
    },
    onSeek(listener) {
      active++;
      const stop = clock.onSeek(listener);
      return () => {
        active--;
        stop();
      };
    },
  };
  const view = render(
    <FramePlayer
      clock={counted}
      rate={PROXY_FRAME_RATE}
      src="https://private.test/proxy.mp4"
      label="Clip"
      onError={() => {}}
    />,
  );
  assert.ok(active > 0);
  act(() => view.unmount());
  assert.equal(active, 0);
});
