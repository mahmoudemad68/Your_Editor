import assert from "node:assert/strict";
import { test } from "node:test";
import { frameAt, frameUs, type FrameRate } from "../editor/time";
import { createPlayerClock } from "./player-clock";
import { PROXY_FRAME_RATE } from "./proxy-rate";
import { driveVideoFrames, frameCentreSeconds, lastFrameIndex } from "./video-frames";

const NTSC: FrameRate = { numerator: "30000", denominator: "1001" };
const at = (index: number) => frameUs(BigInt(index), PROXY_FRAME_RATE);

/** The media element behaviour the driver relies on; seeks settle only when the test says so. */
class FakeVideo extends EventTarget {
  readyState = 0;
  duration = Number.NaN;
  ended = false;
  paused = true;
  seeking = false;
  seeks: number[] = [];
  listeners = 0;
  #time = 0;
  get currentTime() {
    return this.#time;
  }
  set currentTime(value: number) {
    this.#time = value;
    this.seeking = true;
    this.seeks.push(value);
  }
  play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  load(duration: number) {
    this.readyState = 1;
    this.duration = duration;
    this.dispatchEvent(new Event("loadedmetadata"));
  }
  settle() {
    this.seeking = false;
    this.dispatchEvent(new Event("seeked"));
  }
  advance(seconds: number) {
    this.#time = seconds;
  }
  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.listeners++;
    super.addEventListener(...args);
  }
  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.listeners--;
    super.removeEventListener(...args);
  }
}

/** Adds requestVideoFrameCallback, presenting frames on demand. */
class FramePresentingVideo extends FakeVideo {
  callbacks = new Map<number, (now: number, frame: { mediaTime: number }) => void>();
  #id = 0;
  requestVideoFrameCallback(callback: (now: number, frame: { mediaTime: number }) => void) {
    this.callbacks.set(++this.#id, callback);
    return this.#id;
  }
  cancelVideoFrameCallback(id: number) {
    this.callbacks.delete(id);
  }
  present(mediaTime: number) {
    const pending = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of pending) callback(0, { mediaTime });
  }
}

function setup<T extends FakeVideo>(video: T, clock = createPlayerClock()) {
  const ready: (bigint | null)[] = [];
  const driver = driveVideoFrames(
    video as unknown as HTMLVideoElement,
    clock,
    PROXY_FRAME_RATE,
    (last) => ready.push(last),
  );
  return { video, clock, driver, ready };
}

test("a proxy's last frame survives a container duration rounded to a millisecond", () => {
  assert.equal(lastFrameIndex(3, PROXY_FRAME_RATE), 89n);
  // 91 frames last 3.0333… s; a millisecond header says 3.033 or 3.034.
  assert.equal(lastFrameIndex(3.033, PROXY_FRAME_RATE), 90n);
  assert.equal(lastFrameIndex(3.034, PROXY_FRAME_RATE), 90n);
  assert.equal(lastFrameIndex(1800, PROXY_FRAME_RATE), 53_999n);
  assert.equal(lastFrameIndex(1 / 30, PROXY_FRAME_RATE), 0n);
  assert.equal(lastFrameIndex(0.001, PROXY_FRAME_RATE), 0n);
  assert.equal(lastFrameIndex(1001 / 1000, NTSC), 29n);
});

test("seek targets stay near the middle of their frame at every supported position", () => {
  for (const rate of [PROXY_FRAME_RATE, NTSC])
    for (const index of [0n, 1n, 2n, 29n, 30n, 1_799n, 53_999n]) {
      const us = BigInt(Math.round(frameCentreSeconds(index, rate) * 1_000_000));
      assert.equal(frameAt(us - 10_000n, rate), index, `early ${index}`);
      assert.equal(frameAt(us + 10_000n, rate), index, `late ${index}`);
    }
});

test("each step moves one frame and stops at the first and last frame", () => {
  const { video, clock, driver, ready } = setup(new FramePresentingVideo());
  driver.step(1);
  assert.deepEqual(video.seeks, [], "nothing to step before the video loads");
  video.load(1);
  assert.deepEqual(ready, [29n]);

  driver.step(-1);
  assert.equal(clock.get(), 0n);
  for (let index = 1; index <= 29; index++) {
    driver.step(1);
    assert.equal(clock.get(), at(index));
    assert.equal(video.seeks.at(-1), frameCentreSeconds(BigInt(index), PROXY_FRAME_RATE));
  }
  driver.step(1);
  assert.equal(clock.get(), at(29));
  assert.ok(video.seeks.at(-1)! < video.duration);
  driver.step(-1);
  assert.equal(clock.get(), at(28));
  driver.step(-1000);
  assert.equal(clock.get(), 0n);
  driver.step(1000);
  assert.equal(clock.get(), at(29));
});

test("stepping pauses playback and counts from the presented frame", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(10);
  driver.toggle();
  assert.equal(video.paused, false);
  video.present(42 / 30);
  assert.equal(clock.get(), at(42));
  driver.step(1);
  assert.equal(video.paused, true);
  assert.equal(clock.get(), at(43));
});

test("frames presented before a seek settles do not move the clock back", () => {
  const { video, clock } = setup(new FramePresentingVideo());
  video.load(10);
  clock.seek(at(100));
  video.present(3 / 30);
  assert.equal(clock.get(), at(100));
  // The first seek completes, but a second one already replaced it.
  clock.seek(at(200));
  video.dispatchEvent(new Event("seeked"));
  video.present(100 / 30);
  assert.equal(clock.get(), at(200));
  video.settle();
  video.present(201 / 30);
  assert.equal(clock.get(), at(201));
});

test("subscribers only see frame starts inside the video, and none after they unsubscribe", () => {
  const { video, clock } = setup(new FramePresentingVideo());
  video.load(2);
  const first: bigint[] = [];
  const second: bigint[] = [];
  const stopFirst = clock.subscribe(() => first.push(clock.get()));
  const stopSecond = clock.subscribe(() => second.push(clock.get()));
  clock.seek(1_234_567n);
  assert.deepEqual(first, [at(37)]);
  clock.seek(-5n);
  clock.seek(99_000_000n);
  assert.deepEqual(first, [at(37), 0n, at(59)]);
  stopFirst();
  stopFirst();
  clock.seek(at(3));
  assert.equal(first.length, 3);
  assert.deepEqual(second, [at(37), 0n, at(59), at(3)]);
  stopSecond();
  clock.seek(0n);
  assert.equal(second.length, 4);
});

test("a seek made before loading applies on load, and a new source restores the frame", () => {
  const { video, clock, ready } = setup(new FramePresentingVideo());
  clock.seek(at(45));
  assert.deepEqual(video.seeks, []);
  video.load(10);
  assert.deepEqual(video.seeks, [frameCentreSeconds(45n, PROXY_FRAME_RATE)]);
  video.settle();
  video.dispatchEvent(new Event("emptied"));
  video.present(0);
  assert.equal(clock.get(), at(45));
  video.load(10);
  assert.equal(video.seeks.length, 2);
  assert.deepEqual(ready, [299n, null, 299n]);
});

test("playing from the last frame starts again from the first", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(1);
  driver.toggle();
  video.paused = true;
  video.dispatchEvent(new Event("ended"));
  assert.equal(clock.get(), at(29));
  driver.toggle();
  assert.equal(video.paused, false);
  assert.equal(clock.get(), 0n);
});

test("a browser that reports the seek target as mediaTime still moves one frame per step", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(10);
  const steps = [...Array<number>(299).fill(1), ...Array<number>(299).fill(-1)];
  let index = 0;
  for (const step of steps) {
    driver.step(step);
    index += step;
    // Firefox: the picture is right, but mediaTime is the requested time, not the frame's start.
    video.settle();
    video.present(video.seeks.at(-1)!);
    assert.equal(clock.get(), at(index));
    assert.equal(video.seeks.at(-1), frameCentreSeconds(BigInt(index), PROXY_FRAME_RATE));
  }
});

test("frame starts rounded by the container still name their own frame", () => {
  const { video, clock } = setup(new FramePresentingVideo());
  video.load(1800);
  for (const index of [1, 2, 31, 1_799, 53_998])
    for (const roundedTo of [1_000, 90_000, 1_000_000])
      for (const round of [Math.floor, Math.ceil]) {
        video.present(round((index / 30) * roundedTo) / roundedTo);
        assert.equal(clock.get(), at(index), `${index} at 1/${roundedTo}`);
      }
});

test("a pause puts the picture on the clock's frame, and the next step moves one frame", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(10);
  driver.toggle();
  video.present(11 / 30);
  // Firefox: frame 12 is already on screen and never reported; currentTime names a third frame.
  video.advance(10.84 / 30);
  driver.toggle();
  assert.deepEqual(video.seeks, [frameCentreSeconds(11n, PROXY_FRAME_RATE)]);
  assert.equal(clock.get(), at(11));
  video.settle();
  video.present(video.seeks.at(-1)!);
  driver.step(1);
  assert.equal(clock.get(), at(12));
  assert.equal(video.seeks.at(-1), frameCentreSeconds(12n, PROXY_FRAME_RATE));
});

test("a pause does not replace a pending seek, a step, the end, or playback that resumed", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(10);
  driver.toggle();
  clock.seek(at(50));
  driver.toggle();
  assert.deepEqual(video.seeks, [frameCentreSeconds(50n, PROXY_FRAME_RATE)], "pending seek");
  video.settle();
  driver.toggle();
  // Media events are queued: playback can have resumed before the pause is delivered.
  video.dispatchEvent(new Event("pause"));
  assert.equal(video.seeks.length, 1, "resumed");
  video.ended = true;
  video.pause();
  assert.equal(video.seeks.length, 1, "ended");
});

test("without requestVideoFrameCallback the clock follows currentTime until playback pauses", async () => {
  Object.assign(globalThis, {
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 1),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  const { video, clock, driver } = setup(new FakeVideo());
  video.load(10);
  driver.toggle();
  video.advance(1.51);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clock.get(), at(45));
  video.advance(1.54);
  driver.toggle();
  assert.equal(clock.get(), at(46));
  assert.deepEqual(
    video.seeks,
    [frameCentreSeconds(46n, PROXY_FRAME_RATE)],
    "picture and clock agree",
  );
  video.settle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  video.advance(5);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clock.get(), at(46));
});

test("disposing removes every listener and pending callback, and leaves the clock usable", () => {
  const { video, clock, driver } = setup(new FramePresentingVideo());
  video.load(1);
  driver.dispose();
  assert.equal(video.listeners, 0);
  assert.equal(video.callbacks.size, 0);
  clock.seek(5_000_000n);
  assert.deepEqual(video.seeks, []);
  assert.equal(clock.get(), 5_000_000n, "the old video no longer limits the clock");
});
