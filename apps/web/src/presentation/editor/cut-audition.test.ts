import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  auditionRange,
  playSourceRange,
  type AuditionCut,
  type AuditionMedia,
} from "./cut-audition";
import { frameUs, type TimelineClipData } from "./time";

// Animation frames run on the mocked timers of each test.
Object.assign(globalThis, {
  requestAnimationFrame: (draw: FrameRequestCallback) => setTimeout(() => draw(0), 16),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const clip = (change: Partial<TimelineClipData> = {}): TimelineClipData => ({
  id: "clip",
  sourceId: "source",
  inPoint: "4000000",
  outPoint: "10000000",
  timelineStartUs: "2000000",
  ...change,
});
const span = (from: bigint | string, to: bigint | string) => ({
  startUs: String(from),
  endUs: String(to),
});
const cut = (
  timeline: AuditionCut["timeline"],
  source: AuditionCut["source"],
  clipId = "clip",
): AuditionCut => ({ id: "cut", clipId, timeline, source });

test("a cut in a trimmed clip after an earlier cut maps to its place in the source", () => {
  assert.deepEqual(
    auditionRange(clip(), cut(span("3000000", "3500000"), span(5000000n, 5500000n))),
    {
      fromUs: 5_000_000n,
      toUs: 5_500_000n,
      timelineFromUs: 3_000_000n,
    },
  );
  // The whole clip, up to both edges.
  assert.deepEqual(
    auditionRange(clip(), cut(span(2000000n, 8000000n), span(4000000n, 10000000n))),
    {
      fromUs: 4_000_000n,
      toUs: 10_000_000n,
      timelineFromUs: 2_000_000n,
    },
  );
});

test("bounds off the frame grid and very large times keep every microsecond", () => {
  const from = frameUs(91n, { numerator: "30000", denominator: "1001" });
  assert.notEqual(from % 1000n, 0n);
  const odd = auditionRange(
    clip(),
    cut(span(from, from + 100_001n), span(from + 2_000_000n, from + 2_100_001n)),
  );
  assert.equal(odd!.fromUs, from + 2_000_000n);
  assert.equal(odd!.toUs - odd!.fromUs, 100_001n);

  const day = 86_400_000_000n;
  const far = clip({
    inPoint: String(day * 9n),
    outPoint: String(day * 10n),
    timelineStartUs: String(day * 3n + 1n),
  });
  assert.deepEqual(
    auditionRange(far, cut(span(day * 3n + 8n, day * 3n + 9n), span(day * 9n + 7n, day * 9n + 8n))),
    { fromUs: day * 9n + 7n, toUs: day * 9n + 8n, timelineFromUs: day * 3n + 8n },
  );
});

test("a range that is not one unit-rate stretch of the clip is refused", () => {
  const good = cut(span(3000000n, 3500000n), span(5000000n, 5500000n));
  for (const [name, of, change] of [
    ["another clip", clip(), { ...good, clipId: "other" }],
    ["no source", clip({ sourceId: null }), good],
    ["reversed", clip(), cut(span(3500000n, 3000000n), span(5500000n, 5000000n))],
    ["empty", clip(), cut(span(3000000n, 3000000n), span(5000000n, 5000000n))],
    ["before the clip", clip(), cut(span(1900000n, 2500000n), span(3900000n, 4500000n))],
    ["into the next clip", clip(), cut(span(7900000n, 8000001n), span(9900000n, 10000001n))],
    ["changed speed", clip(), cut(span(3000000n, 3500000n), span(5000000n, 6000000n))],
    ["an older timeline", clip({ inPoint: "4100000" }), good],
    ["not canonical", clip(), cut(span("03000000", "3500000"), span(5000000n, 5500000n))],
    ["negative", clip(), cut(span("-1", "3500000"), span(5000000n, 5500000n))],
    ["fraction", clip(), cut(span("3000000.5", "3500000"), span(5000000n, 5500000n))],
  ] as const)
    assert.equal(auditionRange(of, change), null, name);
});

/** A media element whose loading and time the test controls. */
class FakeMedia extends EventTarget {
  duration = 60;
  ended = false;
  error: MediaError | null = null;
  paused = true;
  preload: AuditionMedia["preload"] = "metadata";
  readyState = 0;
  seeking = false;
  /** The end of the data from the start of the file, in seconds. */
  loadedUntil = 0;
  seeks: number[] = [];
  plays = 0;
  refusal: Error | null = null;
  #time = 0;
  get currentTime() {
    return this.#time;
  }
  get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => this.loadedUntil };
  }
  set currentTime(value: number) {
    this.#time = value;
    this.seeking = true;
    this.seeks.push(value);
  }
  /** Time that passes while it plays, unlike a seek. */
  at(value: number) {
    this.#time = value;
  }
  /** True: play() stays pending, as while a browser waits for data. */
  slow = false;
  #interrupts: (() => void)[] = [];
  async play() {
    this.plays++;
    this.paused = false;
    if (this.refusal) throw this.refusal;
    if (!this.slow) return;
    return new Promise<void>((_resolve, reject) => {
      this.#interrupts.push(() => reject(new DOMException("Interrupted.", "AbortError")));
    });
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire("pause");
    for (const interrupt of this.#interrupts.splice(0)) interrupt();
  }
  fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
  loaded(state = 1) {
    this.readyState = state;
    this.fire("loadedmetadata");
  }
  seeked(state = 2) {
    this.seeking = false;
    this.readyState = state;
    this.fire("seeked");
  }
  requestVideoFrameCallback?: HTMLVideoElement["requestVideoFrameCallback"];
  cancelVideoFrameCallback?: HTMLVideoElement["cancelVideoFrameCallback"];
  #shown: VideoFrameRequestCallback | undefined;
  /** Makes it a browser that reports the frames which it shows. */
  reportsFrames() {
    this.requestVideoFrameCallback = (shown) => ((this.#shown = shown), 1);
    this.cancelVideoFrameCallback = () => (this.#shown = undefined);
  }
  shows(mediaTime: number) {
    this.#shown?.(0, { mediaTime } as VideoFrameCallbackMetadata);
  }
  /** Reaches its own end, with the events of a browser. */
  end(silently = false) {
    this.#time = this.duration;
    this.ended = this.paused = true;
    if (silently) return;
    this.fire("timeupdate");
    this.fire("pause");
    this.fire("ended");
  }
}

/**
 * The range [5 s, 5.5 s) of a source, as a sound of 8,000 samples. Times in the tests are source
 * times: the sound itself starts at zero, and the picture at `originUs`.
 */
function setup(
  t: TestContext,
  prepare?: (picture: FakeMedia, sound: FakeMedia) => void,
  { originUs = 0n, fromUs = 5_000_000n, toUs = 5_500_000n } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const picture = new FakeMedia(),
    sound = new FakeMedia();
  const speech = {
    firstSample: Math.ceil((Number(fromUs) * 16) / 1000),
    samples: Math.ceil((Number(toUs) * 16) / 1000) - Math.ceil((Number(fromUs) * 16) / 1000),
  };
  sound.duration = speech.samples / 16_000;
  prepare?.(picture, sound);
  const heard: string[] = [];
  const times: bigint[] = [];
  const playback = playSourceRange({
    picture,
    sound,
    speech,
    fromUs,
    toUs,
    originUs,
    onTime: (at) => times.push(at),
    onStatus: (status) => heard.push(status),
  });
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  };
  /** Moves both elements to source times, without any event or frame. */
  const move = (soundAt: number, pictureAt = soundAt) => {
    sound.at(soundAt - speech.firstSample / 16_000);
    if (!picture.paused) picture.at(pictureAt - Number(originUs) / 1e6);
  };
  /** Moves both, then draws one frame. */
  const play = (soundAt: number, pictureAt = soundAt) => {
    move(soundAt, pictureAt);
    t.mock.timers.tick(16);
  };
  const start = async () => {
    for (const media of [picture, sound]) media.loaded();
    picture.seeked(3);
    sound.seeked(3);
    await settle();
    await pictureMoves();
  };
  /** The sound waits for this after each start and each stall. */
  const pictureMoves = async () => {
    picture.at(picture.currentTime + 0.01);
    sound.fire("timeupdate");
    await settle();
  };
  const { timers } = t.mock;
  return {
    picture,
    sound,
    heard,
    times,
    playback,
    settle,
    move,
    play,
    start,
    pictureMoves,
    timers,
  };
}
const stopped = (...media: FakeMedia[]) => media.every(({ paused }) => paused);
/** A visible page that gets no animation frames, as in QA's second finding. */
function withoutFrames(t: TestContext) {
  t.mock.method(globalThis, "requestAnimationFrame", () => 0);
}

test("both start only when both are at the start of the range, and the sound when the picture moves", async (t) => {
  const { picture, sound, heard, settle, pictureMoves } = setup(t);
  picture.loaded(4);
  assert.deepEqual([picture.seeks, sound.seeks], [[], []]);
  sound.loaded(4);
  assert.deepEqual([picture.seeks, sound.seeks], [[5], []], "the sound begins with the range");
  assert.deepEqual([picture.plays, sound.plays], [0, 0]);
  picture.seeked(4);
  assert.deepEqual([picture.plays, sound.plays], [1, 0]);
  await settle();
  assert.deepEqual([picture.paused, sound.paused, heard], [false, true, []]);
  await pictureMoves();
  assert.deepEqual([picture.paused, sound.paused, heard], [false, false, ["playing"]]);
});

test("the first start waits for more than one frame, but not for long", async (t) => {
  const { picture, sound, heard, pictureMoves, playback, timers } = setup(t);
  picture.loaded();
  sound.loaded(4);
  assert.equal(picture.preload, "auto", "it reads ahead for the range");
  picture.seeked(2);
  timers.tick(499);
  assert.deepEqual([picture.plays, sound.plays], [0, 0], "it could stop again at once");
  timers.tick(1);
  assert.deepEqual([picture.plays, sound.plays], [1, 0], "a browser may load no more by itself");
  await pictureMoves();
  assert.deepEqual(heard, ["playing"]);
  playback.stop();
  assert.equal(picture.preload, "metadata", "and not beyond it");
});

test("a start whose data arrives without an event does not wait for the limit", async (t) => {
  const { picture, sound, timers } = setup(t);
  picture.loaded();
  sound.loaded(4);
  picture.seeked(2);
  picture.loadedUntil = 5.6;
  timers.tick(250);
  assert.deepEqual([picture.plays, sound.plays], [1, 0]);
});

test("the sound is the clock, the picture stops on its last frame, and the sound's end is the end", async (t) => {
  const { picture, sound, heard, times, play, start } = setup(t);
  await start();
  play(5.25);
  assert.equal(times.at(-1), 5_250_000n);
  // The frame of 5.4667 s is the last one in the range. The next one is what follows the cut, so
  // the picture is stopped two frames before and placed on the last one.
  play(5.3999);
  assert.equal(picture.paused, false);
  play(5.4001);
  assert.deepEqual([picture.paused, sound.paused], [true, false], "the last samples still sound");
  assert.equal(picture.seeks.length, 2);
  assert.ok(Math.abs(picture.seeks[1]! - 5.475) < 1e-9);
  play(5.5);
  assert.equal(times.at(-1), 5_500_000n);
  assert.equal(picture.seeks.length, 2, "it is moved once");
  assert.deepEqual(heard, ["playing"]);
  sound.end();
  assert.deepEqual(heard, ["playing", "ended"]);
  const count = times.length;
  play(5.6);
  assert.equal(times.length, count);
  assert.equal(picture.plays, 1);
});

test("a picture that starts later in the source is compared and moved in source time", async (t) => {
  const { picture, sound, heard, times, play, start, settle } = setup(t, undefined, {
    originUs: 500_000n,
  });
  await start();
  assert.deepEqual([picture.seeks, sound.seeks], [[4.5], []]);
  // Equal clocks of the two files would be half a second apart in the source.
  play(5.1);
  assert.deepEqual([picture.currentTime, times.at(-1)], [4.6, 5_100_000n]);
  assert.deepEqual([picture.paused, sound.paused], [false, false]);
  play(5.2, 5.12);
  assert.deepEqual([picture.paused, sound.paused], [false, true]);
  play(5.2, 5.21);
  assert.deepEqual([picture.paused, sound.paused], [false, false]);
  play(5.21, 5.32);
  assert.deepEqual([picture.paused, sound.paused], [true, false]);
  play(5.31);
  assert.deepEqual([picture.paused, sound.paused], [false, false]);
  await settle();
  sound.end();
  picture.at(4.94);
  play(5.5, 5.45);
  assert.deepEqual([heard, picture.seeks.length], [["playing", "ended"], 2]);
});

test("a range before the picture, or past its end, is refused instead of clamped", (t) => {
  for (const [originUs, duration] of [
    [5_000_001n, 60],
    [0n, 5.4],
    [500_000n, 4.9],
  ] as const) {
    const { picture, sound, heard } = setup(t, (video) => (video.duration = duration), {
      originUs,
    });
    picture.loaded();
    sound.loaded();
    assert.deepEqual([heard, picture.seeks, sound.plays], [["failed"], [], 0]);
    t.mock.timers.reset();
  }
});

test("bounds between two samples keep their exact source time", async (t) => {
  // 29.97 fps: frames 31 and 60.
  const { sound, times, play, start } = setup(t, undefined, {
    fromUs: 1_034_367n,
    toUs: 2_002_001n,
  });
  assert.equal(sound.duration, (32_033 - 16_550) / 16_000);
  await start();
  play(1.034375);
  assert.equal(times.at(-1), 1_034_375n);
  sound.end();
  assert.equal(times.at(-1), 2_002_001n);
});

test("the last frame of a range is the last one that starts inside it", async (t) => {
  for (const [originUs, toUs, last] of [
    [0n, 5_500_000n, 164],
    [0n, 5_500_001n, 165],
    [0n, 5_466_666n, 163],
    [0n, 5_466_667n, 164],
    [500_000n, 5_500_000n, 149],
    [33_366n, 5_500_000n, 163],
  ] as const) {
    const { picture, start, play } = setup(t, undefined, { originUs, toUs });
    await start();
    const before = (last - 2) / 30 + Number(originUs) / 1e6;
    play(before - 0.0001);
    assert.equal(picture.paused, false, `${originUs} ${toUs}`);
    play(before + 0.0001);
    assert.equal(picture.paused, true, `${originUs} ${toUs}`);
    const shown = picture.seeks.at(-1)! * 30;
    assert.ok(shown > last && shown < last + 0.5, `${originUs} ${toUs}: ${shown}`);
    t.mock.timers.reset();
  }
});

test("without animation frames a timer stops the picture at the end", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, timers } = setup(t);
  await start();
  for (const at of [5.1, 5.2, 5.3]) {
    move(at);
    timers.tick(100);
  }
  // 100 ms are left before the picture is due to stop.
  timers.tick(99);
  assert.equal(picture.paused, false);
  move(5.401);
  timers.tick(1);
  assert.equal(picture.paused, true, "no event and no frame was needed");
  assert.deepEqual(heard, ["playing"]);
  sound.end();
  assert.deepEqual(heard, ["playing", "ended"]);
});

test("the timer follows a sound that is late, and is set again after a stall", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, settle, pictureMoves, timers } = setup(t);
  await start();
  move(5.3);
  for (let step = 0; step < 5; step++) timers.tick(100);
  assert.equal(picture.paused, false, "the sound is only at 5.3 s");
  sound.readyState = 2;
  sound.fire("waiting");
  assert.equal(stopped(picture, sound), true);
  timers.tick(5_000);
  assert.deepEqual(heard, ["playing", "loading"], "the old timer is gone");
  picture.readyState = sound.readyState = 4;
  sound.fire("canplay");
  await settle();
  await pictureMoves();
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
  sound.fire("playing");
  move(5.3);
  timers.tick(100);
  move(5.401);
  timers.tick(99);
  assert.equal(picture.paused, false);
  timers.tick(1);
  assert.equal(picture.paused, true);
});

test("a sound whose end is never reported is over soon after it is due", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, times, move, start, timers } = setup(t);
  await start();
  move(5.5);
  timers.tick(500);
  assert.deepEqual([picture.paused, heard], [true, ["playing"]]);
  for (let step = 0; step < 40; step++) timers.tick(25);
  assert.deepEqual(heard, ["playing", "ended"]);
  assert.equal(stopped(picture, sound), true);
  assert.equal(times.at(-1), 5_500_000n);
});

test("a sound that stands still without a reason is started again, and then fails", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, settle, timers } = setup(t);
  await start();
  move(5.2);
  picture.readyState = sound.readyState = 4;
  for (let step = 0; step < 19; step++) timers.tick(100);
  assert.deepEqual([heard, sound.plays], [["playing"], 1]);
  // Each time the picture moves again, but the sound does not.
  for (let step = 0; step < 300 && heard.at(-1) !== "failed"; step++) {
    timers.tick(100);
    if (!picture.paused) picture.at(5.22);
    await settle();
  }
  assert.ok(sound.plays > 2);
  assert.equal(heard.filter((status) => status === "failed").length, 1);
  assert.equal(stopped(picture, sound), true);
});

test("a main thread that was busy over the end finds the sound ended, and stops the picture", async (t) => {
  const { picture, sound, heard, start, timers } = setup(t);
  await start();
  // Nothing ran meanwhile: the sound has reached its own end, and the picture went on.
  picture.at(5.9);
  sound.end(true);
  assert.equal(picture.paused, false);
  timers.tick(16);
  assert.equal(picture.paused, true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.475) < 1e-9, "back on the last frame of the range");
  assert.deepEqual(heard, ["playing", "ended"]);
});

test("a picture that falls behind makes the sound wait, and is never moved ahead", async (t) => {
  const { picture, sound, heard, play, start, settle } = setup(t);
  await start();
  play(5.1, 5.04);
  assert.equal(sound.paused, false, "within two proxy frames");
  play(5.12, 5.05);
  assert.deepEqual([picture.paused, sound.paused], [false, true]);
  play(5.12, 5.11);
  assert.equal(sound.paused, true, "until the picture is where the sound stopped");
  play(5.12, 5.13);
  assert.equal(sound.paused, false);
  await settle();
  play(5.38, 5.13);
  assert.equal(sound.paused, true, "also when it is far behind");
  play(5.38, 5.39);
  assert.equal(sound.paused, false);
  assert.deepEqual([picture.seeks, sound.seeks, picture.plays], [[5], [], 1]);
  assert.deepEqual(heard, ["playing"]);
});

test("a picture that is behind when all is heard plays on to its last frame", async (t) => {
  const { picture, sound, heard, play, start, timers } = setup(t);
  await start();
  play(5.44, 5.38);
  sound.end();
  play(5.5, 5.39);
  assert.deepEqual([picture.paused, picture.seeks, heard], [false, [5], ["playing"]]);
  play(5.5, 5.41);
  assert.deepEqual([picture.paused, heard], [true, ["playing", "ended"]]);
  timers.tick(1_000);
  assert.equal(heard.length, 2);
});

test("all is heard and the picture gets no further: the cut is over soon", async (t) => {
  const { picture, sound, heard, play, start, timers } = setup(t);
  await start();
  play(5.44, 5.38);
  sound.end();
  for (let step = 0; step < 40; step++) timers.tick(20);
  assert.deepEqual([picture.paused, heard], [true, ["playing", "ended"]]);
});

test("a picture that runs before the sound waits for it, without a pause in the sound", async (t) => {
  for (const frames of [true, false]) {
    if (!frames) withoutFrames(t);
    const { picture, sound, heard, move, play, start, settle, timers } = setup(t);
    await start();
    // The sound device is slow to start: the sound plays, and its time stands still.
    play(5, 5.045);
    assert.equal(picture.paused, false);
    move(5, 5.12);
    sound.fire("timeupdate");
    assert.deepEqual([picture.paused, sound.paused], [true, false]);
    picture.fire("pause");
    timers.tick(300);
    assert.deepEqual([picture.paused, heard], [true, ["playing"]]);
    move(5.08);
    timers.tick(20);
    assert.equal(picture.paused, true, "the sound is still more than a frame behind it");
    move(5.1);
    timers.tick(20);
    await settle();
    assert.deepEqual([picture.paused, picture.plays, sound.plays], [false, 2, 1]);
    assert.deepEqual([heard, picture.seeks], [["playing"], [5]]);
    play(5.45);
    sound.end();
    assert.equal(heard.at(-1), "ended");
    t.mock.timers.reset();
  }
});

test("without frames and events a timer keeps the picture from running ahead", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, timers } = setup(t);
  await start();
  move(5, 5.045);
  timers.tick(100);
  assert.equal(picture.paused, false);
  move(5, 5.2);
  timers.tick(100);
  assert.deepEqual([picture.paused, sound.paused, heard], [true, false, ["playing"]]);
});

test("a picture that the browser resumes after its last frame is paused again", async (t) => {
  const { picture, sound, heard, play, start } = setup(t);
  await start();
  play(5.45);
  assert.equal(picture.paused, true);
  // WebKit takes over the state of its player, which can be late.
  picture.paused = false;
  picture.fire("play");
  assert.deepEqual([picture.paused, sound.paused, heard], [true, false, ["playing"]]);
});

test("a play() that a hold or the last frame interrupts is not a failure", async (t) => {
  const { picture, sound, heard, move, start, settle, timers } = setup(t, (picture) => {
    picture.slow = true;
  });
  await start();
  assert.deepEqual(heard, ["playing"]);
  move(5, 5.2);
  timers.tick(16);
  assert.deepEqual([picture.paused, sound.paused], [true, false]);
  await settle();
  assert.deepEqual(heard, ["playing"]);
  // It is released, and has to wait again before its second play() has begun.
  move(5.2);
  sound.fire("timeupdate");
  assert.equal(picture.paused, false);
  move(5.2, 5.35);
  sound.fire("timeupdate");
  assert.equal(picture.paused, true);
  move(5.35);
  sound.fire("timeupdate");
  assert.equal(picture.paused, false);
  await settle();
  assert.deepEqual(heard, ["playing"]);
  // Its third play() is interrupted by the last frame.
  move(5.46);
  sound.fire("timeupdate");
  assert.equal(picture.paused, true);
  await settle();
  timers.tick(20);
  assert.deepEqual([heard, sound.paused], [["playing"], false]);
  sound.end();
  assert.deepEqual(heard, ["playing", "ended"]);
});

test("a picture that the browser threw to its end is brought back, not taken for the end", async (t) => {
  const { picture, sound, heard, play, start, pictureMoves } = setup(t);
  await start();
  picture.at(60);
  picture.ended = picture.paused = true;
  play(5.05, 60);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.05) < 1e-9);
  picture.ended = false;
  sound.readyState = 4;
  picture.seeked(4);
  await pictureMoves();
  assert.deepEqual([heard.at(-1), picture.paused, sound.paused], ["playing", false, false]);
});

test("a stall of the sound pauses both until both have data", async (t) => {
  const { picture, sound, heard, settle, play, start, pictureMoves } = setup(t);
  await start();
  play(5.2);
  picture.readyState = 4;
  sound.readyState = 2;
  sound.fire("waiting");
  assert.equal(stopped(picture, sound), true);
  assert.equal(heard.at(-1), "loading");
  assert.equal(picture.preload, "auto");
  await settle();
  assert.equal(picture.plays, 1);
  sound.readyState = 3;
  sound.fire("canplay");
  await pictureMoves();
  assert.equal(stopped(picture, sound), false);
  assert.equal(heard.at(-1), "playing");
});

test("a stall of the picture stops the sound where the picture is, and nothing is skipped", async (t) => {
  for (const frames of [true, false]) {
    if (!frames) withoutFrames(t);
    const { picture, sound, heard, play, move, start, settle, timers } = setup(t);
    await start();
    play(5.1, 5.14);
    picture.readyState = 2;
    picture.fire("waiting");
    assert.equal(sound.paused, false, "the picture has shown more than was heard");
    move(5.145, 5.14);
    sound.fire("timeupdate");
    assert.deepEqual([picture.paused, sound.paused], [false, true]);
    timers.tick(100);
    assert.deepEqual(heard, ["playing"], "too short for a message");
    for (let step = 0; step < 20; step++) timers.tick(20);
    assert.deepEqual([heard, sound.paused], [["playing", "loading"], true]);
    picture.readyState = 4;
    move(5.145, 5.155);
    timers.tick(20);
    await settle();
    assert.deepEqual([heard, sound.paused], [["playing", "loading", "playing"], false]);
    assert.deepEqual([picture.seeks, sound.seeks, picture.plays], [[5], [], 1]);
    t.mock.timers.reset();
  }
});

test("a clock that runs on without a new frame does not start the sound", async (t) => {
  const { picture, sound, heard, settle, playback, timers } = setup(t, (picture) =>
    picture.reportsFrames(),
  );
  picture.loaded();
  sound.loaded(4);
  picture.shows(12); // The place before the seek.
  picture.seeked(4);
  picture.shows(5);
  // What WebKit does when it has nothing more to show.
  picture.at(5.15);
  timers.tick(20);
  assert.deepEqual([picture.paused, sound.paused], [false, true]);
  picture.at(5);
  picture.fire("waiting");
  picture.shows(5);
  timers.tick(20);
  assert.equal(sound.paused, true, "the same frame again");
  picture.at(5.04);
  picture.shows(5.033);
  await settle();
  assert.deepEqual([sound.paused, heard], [false, ["playing"]]);
  playback.stop();
  picture.shows(5.066);
  assert.deepEqual(heard, ["playing"]);
});

test("a clock that stands still while frames are shown does not hold up the sound", async (t) => {
  const { picture, sound, play, timers } = setup(t, (picture) => picture.reportsFrames());
  for (const media of [picture, sound]) media.loaded(4);
  picture.seeked(4);
  // Two frames late, as in WebKit.
  for (const at of [5.066, 5.1]) picture.shows(at);
  assert.equal(sound.paused, false);
  for (const at of [5.05, 5.1, 5.2, 5.3]) {
    picture.shows(at + 0.066);
    play(at, 5);
    assert.deepEqual([picture.paused, sound.paused], [false, false]);
  }
  // No frame comes any more either.
  play(5.4, 5);
  assert.equal(sound.paused, true);
  timers.tick(20);
  assert.deepEqual(picture.seeks, [5]);
});

test("a page that is not drawn hears the cut, although no frame is reported", async (t) => {
  const { picture, sound, settle, timers } = setup(t, (picture) => picture.reportsFrames());
  for (const media of [picture, sound]) media.loaded(4);
  picture.seeked(4);
  picture.at(5.19);
  timers.tick(20);
  assert.equal(sound.paused, true);
  picture.at(5.21);
  timers.tick(20);
  await settle();
  assert.equal(sound.paused, false);
});

test("a browser that wrongly reports a stall, or never its end, does not hold up the cut", async (t) => {
  const { picture, sound, heard, play, start, settle, timers } = setup(t);
  await start();
  // Data for the next second is there.
  play(5.1);
  picture.loadedUntil = 6.1;
  picture.readyState = 2;
  picture.fire("waiting");
  play(5.11, 5.1);
  assert.equal(stopped(picture, sound), false);
  // The same for the sound. It is not there at first, and comes later without an event.
  sound.readyState = 2;
  sound.fire("waiting");
  assert.equal(stopped(picture, sound), true);
  timers.tick(1_000);
  assert.equal(stopped(picture, sound), true);
  sound.loadedUntil = 0.5;
  timers.tick(250);
  await settle();
  play(5.11, 5.12);
  await settle();
  assert.equal(stopped(picture, sound), false);
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
  sound.end();
  play(5.5);
  assert.equal(heard.at(-1), "ended");
});

test("a picture that leaves out a part after a stall is moved back to the sound, once", async (t) => {
  const { picture, sound, heard, play, settle, timers } = setup(t, (picture) =>
    picture.reportsFrames(),
  );
  for (const media of [picture, sound]) media.loaded(4);
  picture.seeked(4);
  for (const at of [5, 5.03]) picture.shows(at);
  play(5, 5.04);
  await settle();
  play(5.1, 5.02);
  assert.equal(sound.paused, true);
  play(5.1, 5.25);
  picture.shows(5.25);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.1) < 1e-9);
  picture.seeked(4);
  await settle();
  for (const at of [5.1, 5.13, 5.22]) {
    picture.at(at);
    picture.shows(at);
  }
  await settle();
  assert.deepEqual([picture.seeks.length, sound.paused], [2, false]);
  play(5.1, 5.23);
  assert.deepEqual([picture.paused, sound.paused], [true, false], "from now on it waits");
  timers.tick(20);
  assert.deepEqual([heard, picture.seeks.length], [["playing", "loading", "playing"], 2]);
});

test("a picture that wrongly reports its end is loaded again where the sound is", async (t) => {
  const { picture, sound, heard, play, start, pictureMoves } = setup(t);
  await start();
  play(5.2);
  picture.ended = picture.paused = true;
  play(5.21);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.21) < 1e-9, "not on the last frame");
  picture.ended = false;
  sound.readyState = 4;
  picture.seeked(4);
  await pictureMoves();
  assert.deepEqual([heard.at(-1), stopped(picture, sound)], ["playing", false]);
});

test("a part that the browser leaves out after a stall is shown, if it was not heard yet", async (t) => {
  for (const [next, seeks, waits] of [
    [5.16, 2, true],
    [5.11, 1, false],
  ] as const) {
    const { picture, sound, play, settle } = setup(t, (picture) => picture.reportsFrames());
    for (const media of [picture, sound]) media.loaded(4);
    picture.seeked(4);
    for (const at of [5, 5.03]) picture.shows(at);
    play(5.1, 5.03);
    assert.equal(sound.paused, true);
    // Close to the sound, but the frames in between were not shown.
    picture.at(next);
    picture.shows(next);
    assert.deepEqual([picture.seeks.length, sound.paused], [seeks, waits]);
    await settle();
    t.mock.timers.reset();
  }
});

test("a picture that is ahead at its end waits before it is placed on the last frame", async (t) => {
  const { picture, sound, play, start } = setup(t);
  await start();
  play(5.33, 5.41);
  assert.deepEqual([picture.paused, sound.paused, picture.seeks], [true, false, [5]]);
  // WebKit sets its clock back, so there is more to show.
  picture.at(5.35);
  play(5.34);
  assert.deepEqual([picture.paused, picture.seeks], [false, [5]]);
  play(5.4, 5.41);
  assert.deepEqual([picture.paused, picture.seeks.length], [true, 2]);
});

test("a picture whose clock leapt past the end shows neither what follows nor less", async (t) => {
  const { picture, sound, play, start, pictureMoves } = setup(t);
  await start();
  play(5.3, 5.47);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.3) < 1e-9, "back to the sound");
  sound.readyState = 4;
  picture.seeked(4);
  await pictureMoves();
  assert.equal(sound.paused, false);
  play(5.35, 5.47);
  picture.seeked(4);
  // The second time at the same place it stays on its last frame.
  await pictureMoves();
  play(5.35, 5.48);
  assert.deepEqual([picture.paused, sound.paused], [true, false]);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.475) < 1e-9);
});

test("a picture that does not move again fails once", async (t) => {
  const { picture, sound, heard, play, start, timers } = setup(t);
  await start();
  play(5.1, 5.02);
  for (let step = 0; step < 1_100; step++) timers.tick(20);
  assert.deepEqual(heard, ["playing", "loading", "failed"]);
  assert.equal(stopped(picture, sound), true);
});

test("a stall in which the sound gets no further fails once, however often it is tried", async (t) => {
  const { picture, sound, heard, play, start, settle, timers } = setup(t);
  await start();
  play(5.1);
  picture.readyState = 4;
  for (let second = 0; second < 25 && heard.at(-1) !== "failed"; second++) {
    sound.loadedUntil = 0;
    sound.fire("waiting");
    sound.loadedUntil = 60;
    for (let step = 0; step < 4; step++) {
      timers.tick(250);
      await settle();
    }
  }
  assert.equal(heard.filter((status) => status === "failed").length, 1);
  assert.equal(stopped(picture, sound), true);
});

test("a picture that runs out of data at its end does not cut the sound short", async (t) => {
  const { picture, sound, heard, move, start } = setup(t);
  await start();
  move(5.5);
  for (let event = 0; event < 2; event++) {
    picture.fire("waiting");
    assert.deepEqual([picture.paused, sound.paused, heard.at(-1)], [true, false, "playing"]);
  }
  sound.end();
  assert.equal(heard.at(-1), "ended");
});

test("a stopped range never plays or reports again, also when its media load later", async (t) => {
  const { picture, sound, heard, times, playback, settle, timers } = setup(t);
  picture.loaded();
  sound.loaded();
  playback.stop();
  picture.seeked(4);
  sound.seeked(4);
  await settle();
  timers.tick(60_000);
  assert.deepEqual([picture.plays, sound.plays, heard, times], [0, 0, [], []]);
});

test("stopping while it plays cancels the timer as well", async (t) => {
  const { picture, sound, heard, times, playback, play, start, timers } = setup(t);
  await start();
  play(5.2);
  playback.stop();
  const count = times.length;
  timers.tick(60_000);
  sound.fire("playing");
  timers.tick(60_000);
  assert.equal(stopped(picture, sound), true);
  assert.deepEqual([heard, times.length], [["playing"], count]);
});

test("stopping while the browser still decides leaves no sound", async (t) => {
  const { picture, sound, heard, playback, settle } = setup(t);
  for (const media of [picture, sound]) media.loaded();
  for (const media of [picture, sound]) media.seeked(3);
  picture.at(5.01);
  sound.fire("timeupdate");
  assert.equal(sound.plays, 1);
  playback.stop();
  await settle();
  assert.equal(stopped(picture, sound), true);
  assert.deepEqual(heard, []);
});

test("another range on the same elements takes over without the first one", async (t) => {
  const first = setup(t);
  const { picture, sound } = first;
  await first.start();
  first.playback.stop();
  const heard: string[] = [];
  // The element has another file now.
  sound.duration = 1;
  sound.at(0);
  const second = playSourceRange({
    picture,
    sound,
    speech: { firstSample: 320_000, samples: 16_000 },
    fromUs: 20_000_000n,
    toUs: 21_000_000n,
    originUs: 0n,
    onTime: () => undefined,
    onStatus: (status) => heard.push(status),
  });
  assert.equal(picture.seeks.at(-1), 20);
  for (const media of [picture, sound]) media.seeked(4);
  await first.settle();
  await first.pictureMoves();
  assert.deepEqual([first.heard, heard], [["playing"], ["playing"]]);
  second.stop();
  assert.equal(stopped(picture, sound), true);
});

test("blocked sound stops the picture too, and resume plays inside the user's action", async (t) => {
  const refusal = Object.assign(new Error("no gesture"), { name: "NotAllowedError" });
  const { picture, sound, heard, playback, pictureMoves, start } = setup(
    t,
    (_picture, blocked) => (blocked.refusal = refusal),
  );
  assert.equal(playback.resume(), false);
  await start();
  assert.deepEqual(heard, ["blocked"]);
  assert.equal(stopped(picture, sound), true);
  sound.refusal = null;
  const before = sound.plays;
  assert.equal(playback.resume(), true);
  assert.equal(sound.plays, before + 1, "called before anything asynchronous");
  assert.equal(sound.paused, true, "until the picture moves");
  await pictureMoves();
  assert.deepEqual([heard, sound.paused], [["blocked", "playing"], false]);
});

for (const [name, fail] of [
  ["a sound that cannot be decoded", ({ sound }) => sound.fire("error")],
  ["a picture that cannot be loaded", ({ picture }) => picture.fire("error")],
  ["media that never load", ({ timers }) => timers.tick(20_000)],
  [
    "a sound that ends before the cut does",
    async ({ sound, picture, start }) => {
      await start();
      sound.at(0.2);
      sound.ended = true;
      sound.fire("ended");
      assert.ok(picture.paused);
    },
  ],
  ...([0.49, 0.51, NaN, Infinity] as const).map(
    (duration) =>
      [
        `a sound of ${duration} s instead of the range`,
        ({ sound, picture }: ReturnType<typeof setup>) => {
          sound.duration = duration;
          picture.loaded();
          sound.loaded();
        },
      ] as const,
  ),
] as [string, (all: ReturnType<typeof setup>) => void | Promise<void>][])
  test(`${name} fails instead of passing as silence`, async (t) => {
    const all = setup(t);
    await fail(all);
    assert.equal(all.heard.at(-1), "failed");
    assert.equal(stopped(all.picture, all.sound), true);
  });

test("a media key that pauses the sound also stops the picture", async (t) => {
  const { picture, sound, heard, play, start } = setup(t);
  await start();
  play(5.1);
  sound.pause();
  assert.equal(picture.paused, true);
  assert.deepEqual(heard, ["playing", "ended"]);
});

test("a cut at the end of the source ends with it", async (t) => {
  const { picture, sound, heard, times, move, play, start } = setup(t, (video) => {
    video.duration = 5.48;
  });
  await start();
  move(5.49, 5.48);
  picture.end();
  play(5.49);
  assert.equal(heard.at(-1), "playing");
  sound.end();
  assert.equal(heard.at(-1), "ended");
  assert.equal(times.at(-1), 5_500_000n);
});
