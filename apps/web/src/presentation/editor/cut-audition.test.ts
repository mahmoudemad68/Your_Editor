import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  auditionRange,
  playSourceRange,
  type AuditionCut,
  type AuditionMedia,
} from "./cut-audition";
import { frameUs, type TimelineClipData } from "./time";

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

const FRAME = 1 / 30;

/** A media element with a clock of its own, which `tick` moves by one millisecond. */
class FakeMedia extends EventTarget {
  duration = 60;
  ended = false;
  error: MediaError | null = null;
  paused = true;
  preload: AuditionMedia["preload"] = "metadata";
  readyState = 0;
  seeking = false;
  seeks: number[] = [];
  plays = 0;
  pauses = 0;
  refusal: Error | null = null;
  /** How long it takes until play() has an effect, in milliseconds. */
  startMs = 0;
  /** What currentTime says. */
  protected time = 0;
  protected waits = 0;
  #interrupts: (() => void)[] = [];
  get currentTime() {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    this.ended = false;
    this.seeking = true;
    this.seeks.push(value);
    this.fire("seeking");
  }
  get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => this.duration };
  }
  async play() {
    this.plays++;
    if (this.paused) this.waits = this.startMs;
    this.paused = false;
    if (this.refusal) throw this.refusal;
    if (this.startMs === 0) return;
    // As in a browser, it is pending until the media run, and a pause rejects it.
    return new Promise<void>((resolve, reject) => {
      setTimeout(resolve, this.startMs);
      this.#interrupts.push(() => reject(new DOMException("Interrupted.", "AbortError")));
    });
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.pauses++;
    this.fire("pause");
    for (const interrupt of this.#interrupts.splice(0)) interrupt();
  }
  fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
  loads() {
    this.readyState = 4;
    this.fire("loadedmetadata");
  }
}

class Sound extends FakeMedia {
  /** What is really heard, in seconds of its file. */
  real = 0;
  /** Firefox moves its clock in steps of 40 ms. */
  step = 0;
  /** The end of its data. */
  until = Infinity;
  /** What Chrome still plays after a pause, in milliseconds. */
  overrunMs = 0;
  /** It says that it plays, and does not. */
  stuck = false;
  #left = 0;
  override get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => Math.min(this.until, this.duration) };
  }
  override pause() {
    if (!this.paused) this.#left = this.overrunMs;
    super.pause();
  }
  override async play() {
    this.time = Math.max(this.time, this.real);
    return super.play();
  }
  tick() {
    if (this.seeking) {
      this.seeking = false;
      this.real = this.time;
      this.fire("seeked");
    }
    if (this.ended || this.stuck) return;
    const rest = this.paused && this.#left > 0;
    if (rest) this.#left--;
    else if (this.paused || this.waits-- > 0) return;
    this.real = Math.min(this.duration, this.real + 0.001);
    if (rest) return;
    if (this.real - this.time >= this.step) this.time = this.real;
    if (this.real < this.duration) return;
    this.time = this.duration;
    this.ended = this.paused = true;
    for (const type of ["timeupdate", "pause", "ended"]) this.fire(type);
  }
}

class Picture extends FakeMedia {
  /** The index of the frame on the screen, and of all that were there. */
  screen: number | null = null;
  shown: { index: number; at: number }[] = [];
  /** The end of its data. The clock stops there. */
  until = Infinity;
  /** The clock runs, the screen stands still, and nothing is reported. */
  frozen = false;
  /** The screen goes on, and nothing is reported. */
  mute = false;
  /** WebKit reports a time that is this much late. */
  bias = 0;
  /** While it plays its clock is this much behind the screen. */
  lag = 0;
  /** Chrome does not report the frame of a seek when it is the one on the screen. */
  quietSeeks = false;
  seekMs = 20;
  #left = 0;
  #count = 0;
  #handle = 0;
  #callbacks = new Map<number, VideoFrameRequestCallback>();
  override get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => Math.min(this.until, this.duration) };
  }
  override get currentTime() {
    return this.paused ? this.time : this.time - this.lag;
  }
  override set currentTime(value: number) {
    super.currentTime = value;
    this.#left = this.seekMs;
  }
  requestVideoFrameCallback?: HTMLVideoElement["requestVideoFrameCallback"] = (callback) => {
    this.#callbacks.set(++this.#handle, callback);
    return this.#handle;
  };
  cancelVideoFrameCallback?: HTMLVideoElement["cancelVideoFrameCallback"] = (handle) => {
    this.#callbacks.delete(handle);
  };
  /** Reports a frame, whatever is on the screen. */
  report(mediaTime: number, presentedFrames = this.#count) {
    const callbacks = [...this.#callbacks.values()];
    this.#callbacks.clear();
    for (const callback of callbacks)
      callback(0, { mediaTime, presentedFrames } as VideoFrameCallbackMetadata);
  }
  /** Puts the frame of its clock on the screen. */
  present(now: number) {
    this.screen = Math.floor(this.time / FRAME + 1e-6);
    this.shown.push({ index: this.screen, at: now });
    this.#count++;
    if (!this.mute) this.report(this.screen / 30 + this.bias);
  }
  tick(now: number) {
    if (this.seeking) {
      if (this.#left-- > 0 || this.time + FRAME > this.until) return;
      this.seeking = false;
      this.fire("seeked");
      const { mute } = this;
      this.mute ||= this.quietSeeks && this.screen === Math.floor(this.time / FRAME + 1e-6);
      this.present(now);
      this.mute = mute;
      return;
    }
    if (this.paused || this.ended || this.waits-- > 0) return;
    if (this.time + 0.001 > this.until) {
      if (this.readyState > 2) {
        this.readyState = 2;
        this.fire("waiting");
      }
      return;
    }
    this.readyState = 4;
    this.time += 0.001;
    if (this.time >= this.duration) {
      this.time = this.duration;
      this.ended = this.paused = true;
      for (const type of ["pause", "ended"]) this.fire(type);
    } else if (!this.frozen && Math.floor(this.time / FRAME + 1e-6) !== this.screen)
      this.present(now);
  }
}

const settle = async () => {
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
};
const stopped = (...media: FakeMedia[]) => media.every(({ paused }) => paused);

/**
 * The range [5 s, 5.5 s) of a source, as a sound of 8,000 samples. Times in the tests are source
 * times: the sound itself starts at zero, and the picture at `originUs`.
 *
 * `run` lets time pass and proves the rule of the whole module after every millisecond: nothing is
 * heard beyond the end of the frame that is on the screen.
 */
function setup(
  t: TestContext,
  prepare?: (picture: Picture, sound: Sound) => void,
  { originUs = 0n, fromUs = 5_000_000n, toUs = 5_500_000n, drawn = true } = {},
) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  Object.assign(globalThis, {
    requestAnimationFrame: (draw: FrameRequestCallback) =>
      drawn ? setTimeout(() => draw(0), 16) : 0,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  const picture = new Picture(),
    sound = new Sound();
  const speech = {
    firstSample: Math.ceil((Number(fromUs) * 16) / 1000),
    samples: Math.ceil((Number(toUs) * 16) / 1000) - Math.ceil((Number(fromUs) * 16) / 1000),
  };
  const origin = Number(originUs) / 1e6,
    first = speech.firstSample / 16_000;
  sound.duration = speech.samples / 16_000;
  prepare?.(picture, sound);
  const heard: string[] = [];
  const times: bigint[] = [];
  /** When each frame of the source time was first heard. */
  const tones = new Map<number, number>();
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
  /** Source time of what is heard. */
  const at = () => first + sound.real;
  const last = Math.ceil((Number(toUs) / 1e6 - origin) * 30 - 1e-6) - 1;
  const over = () => ["ended", "failed", "no-frames"].includes(heard.at(-1)!);
  /** A main thread that is blocked: the media run, and no script does. */
  const block = (ms: number) => {
    const { dispatchEvent } = EventTarget.prototype;
    const late: (() => void)[] = [];
    for (const media of [picture, sound])
      media.dispatchEvent = (event) => {
        late.push(() => dispatchEvent.call(media, event));
        return true;
      };
    const { mute } = picture;
    picture.mute = true;
    for (let passed = 0; passed < ms; passed++) {
      now++;
      picture.tick(now);
      sound.tick();
    }
    picture.mute = mute;
    for (const media of [picture, sound]) media.dispatchEvent = dispatchEvent;
    for (const deliver of late) deliver();
  };
  /** Lets time pass, until `until` says so or the range is over. */
  const run = async (ms: number, until?: () => boolean, strict = true) => {
    for (let passed = 0; passed < ms && !until?.(); passed++) {
      now++;
      const before = sound.real;
      picture.tick(now);
      sound.tick();
      if (sound.real > before) {
        const index = Math.floor((at() - origin) * 30 + 1e-6);
        if (!tones.has(index)) tones.set(index, now);
        if (strict)
          assert.ok(
            at() - origin <= Math.min((picture.screen! + 1) / 30, Infinity) + 1e-6 ||
              picture.screen! >= last,
            `${at()} s is heard on frame ${picture.screen}`,
          );
      }
      t.mock.timers.tick(1);
      await settle();
    }
  };
  /** Milliseconds from the first sight of each frame of the range to its sound. */
  const skews = () =>
    [...tones]
      .filter(([index]) => index > Math.ceil((first - origin) * 30) && index <= last)
      .map(([index, tone]) => tone - picture.shown.find((frame) => frame.index === index)!.at);
  const load = () => {
    for (const media of [picture, sound]) media.loads();
  };
  return {
    ...{ picture, sound, heard, times, playback, load, run, block, over, at, skews, last },
    now: () => now,
  };
}
/** Every frame of the range is shown, in order and none twice, unless a seek showed it again. */
function assertAllShown({ picture, last }: ReturnType<typeof setup>, first: number) {
  const seen = picture.shown.filter(
    (frame, i) => frame.index !== picture.shown[i - 1]?.index && i > 0,
  );
  const order = [picture.shown[0]!, ...seen].map(({ index }) => index);
  assert.deepEqual(
    [...new Set(order)],
    Array.from({ length: last - first + 1 }, (_, i) => first + i),
  );
}

test("the range plays once: the sound a frame behind the picture, to the last sample and frame", async (t) => {
  const all = setup(t);
  const { picture, sound, heard, times, load, run, skews } = all;
  assert.deepEqual([picture.plays, sound.plays], [0, 0]);
  load();
  assert.deepEqual([picture.seeks, sound.seeks], [[5], []], "the sound begins with the range");
  assert.equal(picture.preload, "auto", "it reads ahead for the range");
  await run(200);
  assert.deepEqual([sound.plays, heard], [1, ["playing"]]);
  await run(2_000, all.over);
  assert.deepEqual([heard, sound.real], [["playing", "ended"], 0.5]);
  assert.deepEqual([sound.plays, sound.pauses, sound.seeks], [1, 0, []], "without an interruption");
  for (const skew of skews()) assert.ok(skew >= 20 && skew <= 66, `${skews()}`);
  assertAllShown(all, 150);
  assert.equal(picture.screen, 164);
  assert.deepEqual([times[0], times.at(-1)], [5_000_000n, 5_500_000n]);
  assert.ok(times.every((time, i) => i === 0 || time >= times[i - 1]!));
  assert.equal(picture.preload, "metadata", "and not beyond it");
  assert.equal(stopped(picture, sound), true);
});

test("a picture that starts later in the source is compared and moved in source time", async (t) => {
  const all = setup(t, undefined, { originUs: 500_000n });
  all.load();
  await all.run(2_000, all.over);
  assert.deepEqual([all.picture.seeks[0], all.heard], [4.5, ["playing", "ended"]]);
  assertAllShown(all, 135);
  // Equal clocks of the two files would be half a second apart in the source.
  for (const skew of all.skews()) assert.ok(skew >= 20 && skew <= 66, `${all.skews()}`);
});

test("bounds between frames and samples keep their exact time, and the last frame starts inside", async (t) => {
  for (const [originUs, fromUs, toUs, first, last] of [
    // 29.97 fps: frames 31 and 60.
    [0n, 1_034_367n, 2_002_001n, 31, 60],
    [0n, 5_000_000n, 5_500_001n, 150, 165],
    [0n, 5_000_000n, 5_466_666n, 150, 163],
    [0n, 5_020_000n, 5_466_667n, 150, 164],
    [33_366n, 5_000_000n, 5_500_000n, 148, 163],
  ] as const) {
    const all = setup(t, undefined, { originUs, fromUs, toUs });
    assert.equal(all.last, last);
    all.load();
    await all.run(3_000, all.over);
    assert.deepEqual([all.heard, all.times.at(-1)], [["playing", "ended"], toUs], `${toUs}`);
    assertAllShown(all, first);
    assert.equal(all.picture.screen, last, "nothing that follows the cut is on the screen");
  }
});

test("a range before the picture, or past its end, is refused instead of clamped", (t) => {
  for (const [originUs, duration] of [
    [5_000_001n, 60],
    [0n, 5.4],
    [500_000n, 4.9],
  ] as const) {
    const { picture, sound, heard, load } = setup(t, (video) => (video.duration = duration), {
      originUs,
    });
    load();
    assert.deepEqual([heard, picture.seeks, sound.plays], [["failed"], [], 0]);
  }
});

test("very short cuts are heard and shown whole", async (t) => {
  for (const [fromUs, toUs] of [
    [5_000_000n, 5_020_000n],
    [5_000_000n, 5_033_333n],
    [5_020_000n, 5_050_000n],
    [5_000_000n, 5_100_000n],
    [5_010_000n, 5_110_000n],
  ] as const) {
    const all = setup(t, (_picture, sound) => (sound.startMs = 80), { fromUs, toUs });
    all.load();
    await all.run(4_000, all.over);
    assert.deepEqual(all.heard, ["playing", "ended"], `${fromUs} ${toUs}`);
    assertAllShown(all, 150);
    assert.equal(all.picture.screen, all.last);
  }
});

test("each browser's clock: late devices, coarse steps, late labels and sound after a pause", async (t) => {
  for (const [name, prepare] of [
    ["a device that opens slowly", (_picture, sound) => (sound.startMs = 1_900)],
    ["Firefox", (_picture, sound) => Object.assign(sound, { startMs: 30, step: 0.04 })],
    ["WebKit", (picture) => (picture.bias = 2 / 30)],
    ["Chrome", (_picture, sound) => Object.assign(sound, { startMs: 60, overrunMs: 70 })],
  ] as [string, (picture: Picture, sound: Sound) => unknown][])
    for (const fromUs of [5_000_000n, 5_020_000n]) {
      const all = setup(t, prepare, { fromUs, toUs: 6_000_000n });
      all.load();
      await all.run(6_000, all.over);
      assert.deepEqual(all.heard.slice(-2), ["playing", "ended"], name);
      assertAllShown(all, 150);
      // The frame that proves the start waits for a device that opens.
      for (const skew of all.skews().slice(1))
        assert.ok(skew >= 0 && skew <= 67, `${name} ${all.skews()}`);
    }
});

test("without a report of the seek, the first frames tell how late their times are", async (t) => {
  for (const [bias, lag] of [
    [0, 0],
    [0, 0.018],
    [2 / 30, 0],
  ] as const) {
    const all = setup(
      t,
      (picture) => Object.assign(picture, { bias, lag, quietSeeks: true, screen: 150 }),
      { toUs: 6_000_000n },
    );
    all.load();
    await all.run(6_000, all.over);
    assert.deepEqual(all.heard.slice(-2), ["playing", "ended"]);
    assert.equal(all.picture.seeks.length, 2, "it was never put back");
    assert.equal(all.sound.plays, 1);
    for (const skew of all.skews().slice(1))
      assert.ok(skew >= 0 && skew <= 67, `${bias} ${lag}: ${all.skews()}`);
  }
});

test("a freeze near the end is recovered from, also without a report of the seek", async (t) => {
  for (const quietSeeks of [false, true])
    for (const lag of [0, 0.018])
      for (let ms = -130; ms <= 0; ms += 5) {
        const all = setup(t, (picture) =>
          Object.assign(picture, { quietSeeks, lag, screen: quietSeeks ? 150 : null }),
        );
        const { picture, load, run, over } = all;
        load();
        await run(3_000, () => picture.currentTime >= 5.5 + ms / 1000);
        picture.frozen = true;
        await run(1_000);
        picture.frozen = false;
        await run(10_000, over);
        assert.equal(all.heard.at(-1), "ended", `${quietSeeks} ${lag} ${ms} ms`);
        assert.equal(picture.screen, 164);
        assertAllShown(all, 150);
      }
});

test("without animation frames, timers and events do the same", async (t) => {
  const all = setup(t, undefined, { drawn: false });
  all.load();
  await all.run(2_000, all.over);
  assert.deepEqual([all.heard, all.picture.screen], [["playing", "ended"], 164]);
  for (const skew of all.skews()) assert.ok(skew >= 20 && skew <= 66, `${all.skews()}`);
});

/** What stops the picture, and what lets it go on. Each keeps the sound inside the last frame. */
const FREEZES: [string, (picture: Picture) => void, (picture: Picture) => void][] = [
  [
    "its data stop",
    (picture) => (picture.until = picture.currentTime),
    (picture) => (picture.until = Infinity),
  ],
  [
    "the screen stands still and the clock runs",
    (picture) => (picture.frozen = true),
    (picture) => (picture.frozen = false),
  ],
];
for (const [name, freeze, thaw] of FREEZES)
  test(`a freeze before, on or after any frame keeps its sound after it: ${name}`, async (t) => {
    // The marker is frame 157. The freeze begins up to two frames before it and after it.
    // WebKit reports late times, and Chrome is heard late after each start.
    for (const [bias, startMs] of [
      [0, 0],
      [2 / 30, 0],
      [0, 60],
    ] as const)
      for (let ms = -70; ms <= 70; ms += 10) {
        const all = setup(
          t,
          (picture, sound) => {
            picture.bias = bias;
            sound.startMs = startMs;
          },
          { toUs: 5_900_000n },
        );
        const { picture, sound, heard, load, run, over } = all;
        load();
        await run(2_000, () => picture.currentTime >= 157 / 30 + ms / 1000);
        assert.equal(sound.paused, false);
        freeze(picture);
        await run(249);
        const place = sound.real;
        assert.deepEqual([sound.paused, heard], [true, ["playing"]], "too short for a message");
        await run(1_500);
        assert.deepEqual([sound.real, heard], [place, ["playing", "loading"]], "it stays there");
        thaw(picture);
        await run(5_000, over);
        // `run` has proved that no tone came before its frame.
        assert.deepEqual(heard, ["playing", "loading", "playing", "ended"], `${ms} ms`);
        assert.ok(Math.abs(sound.real - 0.9) < 1e-9, "all of it is heard, and nothing twice");
        assert.deepEqual(sound.seeks, []);
        assertAllShown(all, 150);
        for (const [i, to] of picture.seeks.entries())
          if (i > 0 && i < picture.seeks.length - 1)
            assert.ok(to <= 5 + place + FRAME, "it is not moved ahead to catch up");
      }
  });

test("a gap in the reports holds the sound, although the clock and the screen go on", async (t) => {
  for (let ms = -40; ms <= 40; ms += 10) {
    const all = setup(t, undefined, { toUs: 5_900_000n });
    const { picture, sound, heard, load, run, over } = all;
    load();
    await run(2_000, () => picture.currentTime >= 157 / 30 + ms / 1000);
    picture.mute = true;
    await run(600);
    assert.equal(sound.paused, true);
    assert.ok(picture.screen! <= 160, "the picture does not run through the range alone");
    picture.mute = false;
    await run(5_000, over);
    assert.deepEqual(heard, ["playing", "loading", "playing", "ended"]);
    assertAllShown(all, 150);
  }
});

test("a clock that runs without frames never starts the sound: loading, then one failure by 20 s", async (t) => {
  for (const stop of ["frozen", "mute"] as const) {
    const all = setup(t, (picture) => (picture[stop] = true));
    const { picture, sound, heard, load, run, now } = all;
    const from = now();
    load();
    // It is "loading" until something else is told.
    await run(25_000, all.over);
    assert.deepEqual([heard, sound.plays], [["failed"], 0]);
    assert.ok(now() - from <= 20_010, `${now() - from}`);
    assert.equal(stopped(picture, sound), true);
  }
});

test("after a stall a running clock does not start the sound either", async (t) => {
  const { picture, sound, heard, load, run, over } = setup(t);
  load();
  await run(300);
  picture.frozen = true;
  await run(100);
  const { plays, real } = sound;
  picture.fire("waiting");
  await run(25_000, over);
  assert.deepEqual([sound.plays, sound.real], [plays, real]);
  assert.deepEqual(heard, ["playing", "loading", "failed"]);
});

test("after the sound itself waited, in the middle of a frame, the picture has to move as well", async (t) => {
  const { picture, sound, heard, load, run, over, at } = setup(t, (_picture, sound) => {
    sound.startMs = 60;
  });
  load();
  await run(300);
  await run(100, () => (at() * 30) % 1 < 0.1);
  picture.frozen = true;
  sound.fire("waiting");
  const { plays, real } = sound;
  await run(25_000, over);
  assert.deepEqual([sound.plays, sound.real], [plays, real]);
  assert.deepEqual(heard, ["playing", "loading", "failed"]);
});

test("frames that are old, repeated, of the seek or out of the range prove nothing", async (t) => {
  const { picture, sound, heard, load, run } = setup(t, (picture) => (picture.mute = true));
  load();
  picture.report(12, 1); // The place before the seek.
  await run(40);
  picture.report(5, 2); // The seek itself.
  await run(60);
  for (const [mediaTime, count] of [
    [5, 2], // Again.
    [5, 3], // Drawn again.
    [5 + FRAME, 2], // Not a new one by its count.
    [4.9, 4], // Before the range.
    [12, 5], // Far behind it.
  ] as const) {
    picture.report(mediaTime, count);
    await run(10);
    assert.equal(sound.plays, 0, `${mediaTime} ${count}`);
  }
  assert.deepEqual(heard, []);
});

test("a new frame of this attempt starts the sound, and one from before a seek does not", async (t) => {
  const { picture, sound, load, run } = setup(t);
  const asked: VideoFrameRequestCallback[] = [];
  const { requestVideoFrameCallback } = picture;
  picture.requestVideoFrameCallback = (callback) => {
    asked.push(callback);
    return requestVideoFrameCallback!.call(picture, callback);
  };
  load();
  await run(200);
  assert.equal(sound.plays, 1);
  picture.frozen = true;
  await run(400);
  const { plays } = sound;
  // All of the callbacks that were asked for before the picture was put back.
  for (const callback of asked.slice(0, -1))
    callback(0, { mediaTime: 5.4, presentedFrames: 900 } as VideoFrameCallbackMetadata);
  await run(50);
  assert.equal(sound.plays, plays);
});

test("a browser that does not report frames is told apart from a failure, and plays nothing", (t) => {
  for (const missing of ["requestVideoFrameCallback", "cancelVideoFrameCallback"] as const) {
    const { picture, sound, heard, load, playback } = setup(t, (picture) => {
      picture[missing] = undefined;
    });
    load();
    assert.deepEqual([heard, picture.plays, sound.plays], [["no-frames"], 0, 0]);
    assert.equal(playback.resume(), false);
    playback.stop();
    assert.deepEqual([heard, picture.seeks], [["no-frames"], []]);
  }
});

test("a part that the browser left out is shown after all, and is not heard before", async (t) => {
  const all = setup(t, undefined, { toUs: 6_000_000n });
  const { picture, sound, heard, load, run, over } = all;
  load();
  await run(300);
  const { seeks } = picture;
  // Firefox lets its clock run on in a stall, and goes on where it is then.
  (picture as unknown as { time: number }).time += 0.4;
  await run(5_000, over);
  assert.ok(seeks.length >= 2 && seeks[1]! < 5.3, "back to the sound");
  assert.equal(heard.at(-1), "ended");
  assert.ok(Math.abs(sound.real - 1) < 1e-9);
  assert.deepEqual(
    [...new Set(picture.shown.map(({ index }) => index))].sort((a, b) => a - b),
    Array.from({ length: 30 }, (_, i) => 150 + i),
  );
});

test("a page that was blocked goes on, and ends on the last frame", async (t) => {
  for (const [ms, ended] of [
    [150, false],
    [900, true],
  ] as const) {
    const all = setup(t, undefined, { toUs: 5_600_000n });
    const { picture, sound, heard, load, run, block, over } = all;
    load();
    await run(200);
    // Nothing can be done meanwhile. The file holds nothing that follows the cut.
    block(ms);
    assert.equal(sound.ended, ended);
    await run(5_000, over, false);
    assert.equal(heard.at(-1), "ended");
    assert.equal(picture.screen, all.last, "not what follows the cut");
  }
});

test("a picture whose data arrive late, or without an event, is waited for", async (t) => {
  const all = setup(t, (picture) => (picture.until = 5.05));
  const { picture, sound, heard, load, run, over } = all;
  load();
  await run(1_000);
  assert.deepEqual([picture.plays, sound.plays, heard], [0, 0, []]);
  picture.until = 5.8;
  await run(5_000, over);
  assert.deepEqual(heard, ["playing", "ended"]);
  assertAllShown(all, 150);
});

test("a picture that throws itself to its end is brought back", async (t) => {
  const { picture, sound, heard, load, run, over } = setup(t);
  load();
  await run(300);
  (picture as unknown as { time: number }).time = 60;
  await run(5_000, over);
  assert.deepEqual([heard.at(-1), picture.screen, sound.real], ["ended", 164, 0.5]);
});

test("a stall of the sound pauses both until both have data", async (t) => {
  const { picture, sound, heard, load, run, over } = setup(t);
  load();
  await run(300);
  sound.readyState = 2;
  sound.until = 0.35;
  sound.fire("waiting");
  assert.equal(stopped(picture, sound), true);
  await run(500);
  assert.deepEqual([stopped(picture, sound), heard], [true, ["playing", "loading"]]);
  // The data come without an event.
  sound.until = 0.5;
  await run(3_000, over);
  assert.deepEqual(heard, ["playing", "loading", "playing", "ended"]);
});

test("a sound that says it plays and stands still is started again, and then fails", async (t) => {
  const { picture, sound, heard, load, run, over, now } = setup(t);
  load();
  await run(300);
  sound.stuck = true;
  const { plays } = sound,
    from = now();
  await run(60_000, over);
  assert.ok(sound.plays > plays);
  assert.equal(heard.filter((status) => status === "failed").length, 1);
  assert.ok(now() - from < 30_000);
  assert.equal(stopped(picture, sound), true);
});

test("a stopped range never plays or reports again, wherever it was", async (t) => {
  for (const ms of [0, 10, 60, 90, 200, 480]) {
    const { picture, sound, heard, times, playback, load, run } = setup(t);
    load();
    await run(ms);
    playback.stop();
    const before = [picture.plays, sound.plays, heard.length, times.length];
    await run(30_000);
    sound.fire("playing");
    picture.report(5.4, 99);
    assert.deepEqual([picture.plays, sound.plays, heard.length, times.length], before, `${ms}`);
    assert.equal(stopped(picture, sound), true);
  }
});

test("another range on the same elements takes over without the first one", async (t) => {
  const first = setup(t);
  const { picture, sound } = first;
  first.load();
  await first.run(300);
  first.playback.stop();
  const heard: string[] = [];
  // The element has another file now.
  Object.assign(sound, { duration: 1, real: 0, time: 0 });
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
  await first.run(300, undefined, false);
  assert.deepEqual([first.heard, heard], [["playing"], ["playing"]]);
  second.stop();
  assert.equal(stopped(picture, sound), true);
});

test("blocked sound stops the picture too, and resume plays inside the user's action", async (t) => {
  const refusal = Object.assign(new Error("no gesture"), { name: "NotAllowedError" });
  const { picture, sound, heard, playback, load, run, over } = setup(
    t,
    (_picture, blocked) => (blocked.refusal = refusal),
  );
  assert.equal(playback.resume(), false);
  load();
  // The browser refuses before anything is heard.
  await run(1_000, () => heard.length > 0);
  await run(500);
  assert.deepEqual([heard, stopped(picture, sound), sound.real], [["blocked"], true, 0]);
  sound.refusal = null;
  const before = sound.plays;
  assert.equal(playback.resume(), true);
  assert.equal(sound.plays, before + 1, "called before anything asynchronous");
  assert.equal(sound.paused, true, "until the picture moves");
  await run(3_000, over);
  assert.deepEqual(heard, ["blocked", "playing", "ended"]);
});

for (const [name, fail] of [
  ["a sound that cannot be decoded", ({ sound }) => sound.fire("error")],
  ["a picture that cannot be loaded", ({ picture }) => picture.fire("error")],
  ["media that never load", ({ run }) => run(20_010)],
  [
    "a sound that ends before the cut does",
    async ({ sound, load, run }) => {
      load();
      await run(300);
      sound.ended = true;
      sound.fire("ended");
    },
  ],
  ...([0.49, 0.51, NaN, Infinity] as const).map(
    (duration) =>
      [
        `a sound of ${duration} s instead of the range`,
        ({ sound, load }: ReturnType<typeof setup>) => {
          sound.duration = duration;
          load();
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

test("a media key that pauses either one also stops the other", async (t) => {
  for (const which of ["sound", "picture"] as const) {
    const all = setup(t);
    all.load();
    await all.run(300);
    all[which].pause();
    assert.equal(stopped(all.picture, all.sound), true);
    assert.deepEqual(all.heard, ["playing", "ended"]);
  }
});

test("a picture that the browser resumes after its last frame is paused again", async (t) => {
  const { picture, heard, load, run } = setup(t);
  load();
  await run(1_000, () => picture.seeks.length === 2);
  assert.equal(picture.paused, true);
  // WebKit takes over the state of its player, which can be late.
  picture.paused = false;
  picture.fire("play");
  assert.deepEqual([picture.paused, heard], [true, ["playing"]]);
});

test("a cut at the end of the source ends with it", async (t) => {
  const all = setup(t, (video) => (video.duration = 5.48));
  all.load();
  await all.run(3_000, all.over);
  assert.deepEqual([all.heard, all.times.at(-1)], [["playing", "ended"], 5_500_000n]);
});
