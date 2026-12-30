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
  playbackRate = 1;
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
  };
  const { timers } = t.mock;
  return { picture, sound, heard, times, playback, settle, move, play, start, timers };
}
const stopped = (...media: FakeMedia[]) => media.every(({ paused }) => paused);
/** A visible page that gets no animation frames, as in QA's second finding. */
function withoutFrames(t: TestContext) {
  t.mock.method(globalThis, "requestAnimationFrame", () => 0);
}

test("both start together, only when both are at the start of the range", async (t) => {
  const { picture, sound, heard, settle } = setup(t);
  picture.loaded(4);
  assert.deepEqual([picture.seeks, sound.seeks], [[], []]);
  sound.loaded(4);
  assert.deepEqual([picture.seeks, sound.seeks], [[5], []], "the sound begins with the range");
  assert.deepEqual([picture.plays, sound.plays], [0, 0]);
  picture.seeked(4);
  assert.deepEqual([picture.plays, sound.plays], [1, 1]);
  assert.deepEqual(heard, [], "nothing claims to play before the browser accepts it");
  await settle();
  assert.deepEqual(heard, ["playing"]);
});

test("the first start waits for more than one frame, but not for long", async (t) => {
  const { picture, sound, heard, settle, playback, timers } = setup(t);
  picture.loaded();
  sound.loaded(4);
  assert.equal(picture.preload, "auto", "it reads ahead for the range");
  picture.seeked(2);
  timers.tick(499);
  assert.deepEqual([picture.plays, sound.plays], [0, 0], "it could stop again at once");
  timers.tick(1);
  assert.deepEqual([picture.plays, sound.plays], [1, 1], "a browser may load no more by itself");
  await settle();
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
  assert.deepEqual([picture.plays, sound.plays], [1, 1]);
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
  assert.equal(picture.currentTime, 4.6);
  assert.deepEqual([picture.playbackRate, times.at(-1)], [1, 5_100_000n]);
  play(5.12, 5.17);
  assert.equal(picture.playbackRate, 0.9);
  play(5.14, 5.08);
  assert.equal(picture.playbackRate, 1.1);
  play(5.4, 5.1);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 4.9) < 1e-9);
  sound.readyState = 4;
  picture.seeked(4);
  await settle();
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
  sound.end();
  assert.equal(heard.at(-1), "ended");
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
  const { picture, sound, heard, move, start, settle, timers } = setup(t);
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

test("a sound that stands still without a reason fails", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, timers } = setup(t);
  await start();
  move(5.2);
  for (let step = 0; step < 195; step++) timers.tick(100);
  assert.deepEqual(heard, ["playing"]);
  for (let step = 0; step < 10; step++) timers.tick(100);
  assert.deepEqual(heard, ["playing", "failed"]);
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

test("a picture that drifts is sped up or slowed, and moved when it is far off", async (t) => {
  const { picture, sound, heard, play, start, settle } = setup(t);
  await start();
  play(5.1, 5.12);
  assert.equal(picture.playbackRate, 1, "within one proxy frame");
  play(5.12, 5.17);
  assert.equal(picture.playbackRate, 0.9);
  play(5.14, 5.16);
  assert.equal(picture.playbackRate, 0.9, "until it is aligned again");
  play(5.16, 5.161);
  assert.equal(picture.playbackRate, 1);
  play(5.2, 5.15);
  assert.equal(picture.playbackRate, 1.1);
  assert.deepEqual([picture.seeks.length, sound.seeks.length], [1, 0]);

  play(5.4, 5.1);
  assert.equal(stopped(picture, sound), true);
  assert.equal(picture.seeks.at(-1), 5.4);
  assert.equal(sound.seeks.length, 0, "the sound is never moved");
  sound.readyState = 4;
  picture.seeked(4);
  await settle();
  assert.equal(stopped(picture, sound), false);
  assert.equal(picture.playbackRate, 1);
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
});

test("a picture that began late hurries until it is with the sound again", async (t) => {
  const { picture, play, start } = setup(t);
  await start();
  play(5.2, 5.05);
  assert.equal(picture.playbackRate, 1.5);
  play(5.25, 5.2);
  assert.equal(picture.playbackRate, 1.5, "not only until it is less far behind");
  play(5.3, 5.28);
  assert.equal(picture.playbackRate, 1);
  assert.equal(picture.seeks.length, 1);
});

test("a picture that runs before the sound waits for it, without a pause in the sound", async (t) => {
  for (const frames of [true, false]) {
    if (!frames) withoutFrames(t);
    const { picture, sound, heard, move, play, start, settle, timers } = setup(t);
    await start();
    // The sound device is slow to start: the sound plays, and its time stands still.
    play(5, 5.09);
    assert.equal(picture.paused, false);
    move(5, 5.11);
    sound.fire("timeupdate");
    assert.deepEqual([picture.paused, sound.paused], [true, false]);
    picture.fire("pause");
    timers.tick(300);
    assert.deepEqual([picture.paused, heard], [true, ["playing"]]);
    move(5.09);
    timers.tick(20);
    assert.equal(picture.paused, true, "the sound is still two frames behind it"); // 5.11 s
    move(5.1);
    timers.tick(20);
    await settle();
    assert.deepEqual([picture.paused, picture.plays, sound.plays], [false, 2, 1]);
    assert.deepEqual([heard, picture.seeks], [["playing"], [5]]);
    sound.end();
    assert.equal(heard.at(-1), "ended");
    t.mock.timers.reset();
  }
});

test("without frames and events a timer keeps the picture from running ahead", async (t) => {
  withoutFrames(t);
  const { picture, sound, heard, move, start, timers } = setup(t);
  await start();
  move(5, 5.1);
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
  assert.deepEqual(heard, [], "the picture has not begun");
  move(5, 5.2);
  timers.tick(16);
  assert.deepEqual([picture.paused, sound.paused], [true, false]);
  await settle();
  assert.deepEqual(heard, ["playing"], "the sound plays, and the picture waits for it");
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
  const { picture, sound, heard, play, start, settle } = setup(t);
  await start();
  picture.at(60);
  picture.ended = picture.paused = true;
  play(5.05, 60);
  assert.equal(stopped(picture, sound), true);
  assert.ok(Math.abs(picture.seeks.at(-1)! - 5.05) < 1e-9);
  picture.ended = false;
  sound.readyState = 4;
  picture.seeked(4);
  await settle();
  assert.deepEqual([heard.at(-1), picture.paused, sound.paused], ["playing", false, false]);
});

for (const stalled of ["picture", "sound"] as const)
  test(`a stall of the ${stalled} pauses both until both have data`, async (t) => {
    const all = setup(t);
    const { picture, sound, heard, settle, play, start } = all;
    await start();
    play(5.2);
    sound.readyState = picture.readyState = 4;
    all[stalled].readyState = 2;
    all[stalled].fire("waiting");
    assert.equal(stopped(picture, sound), true);
    assert.equal(heard.at(-1), "loading");
    assert.equal(picture.preload, "auto");
    await settle();
    assert.equal(sound.plays, 1);
    all[stalled].readyState = 3;
    all[stalled].fire("canplay");
    await settle();
    assert.equal(stopped(picture, sound), false);
    assert.equal(heard.at(-1), "playing");
  });

test("a browser that wrongly reports a stall, or never its end, does not hold up the cut", async (t) => {
  const { picture, sound, heard, play, start, settle, timers } = setup(t);
  await start();
  play(5.1);
  // Data for the next second is there.
  picture.loadedUntil = 6.1;
  picture.fire("waiting");
  assert.equal(stopped(picture, sound), false);
  // It is not there, and comes later without an event or a higher state.
  picture.loadedUntil = 5.2;
  picture.readyState = 2;
  picture.fire("waiting");
  assert.equal(stopped(picture, sound), true);
  sound.readyState = 4;
  timers.tick(1_000);
  assert.equal(stopped(picture, sound), true);
  picture.loadedUntil = 5.7;
  timers.tick(250);
  await settle();
  assert.equal(stopped(picture, sound), false);
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
  sound.end();
  assert.equal(heard.at(-1), "ended");
});

test("a stall in which the sound gets no further fails once, however often it is tried", async (t) => {
  const { picture, sound, heard, play, start, settle, timers } = setup(t);
  await start();
  play(5.1);
  sound.readyState = 4;
  for (let second = 0; second < 25 && heard.at(-1) !== "failed"; second++) {
    picture.loadedUntil = 0;
    picture.fire("waiting");
    picture.loadedUntil = 60;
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
  assert.deepEqual([first.heard, heard], [["playing"], ["playing"]]);
  second.stop();
  assert.equal(stopped(picture, sound), true);
});

test("blocked sound stops the picture too, and resume plays inside the user's action", async (t) => {
  const refusal = Object.assign(new Error("no gesture"), { name: "NotAllowedError" });
  const { picture, sound, heard, playback, settle, start } = setup(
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
  await settle();
  assert.deepEqual(heard, ["blocked", "playing"]);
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
