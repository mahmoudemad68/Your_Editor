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
  seeks: number[] = [];
  plays = 0;
  refusal: Error | null = null;
  #time = 0;
  get currentTime() {
    return this.#time;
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
  async play() {
    this.plays++;
    this.paused = false;
    if (this.refusal) throw this.refusal;
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire("pause");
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
}

function setup(t: TestContext, prepare?: (picture: FakeMedia, sound: FakeMedia) => void) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const picture = new FakeMedia(),
    sound = new FakeMedia();
  prepare?.(picture, sound);
  const heard: string[] = [];
  const times: bigint[] = [];
  const playback = playSourceRange({
    picture,
    sound,
    fromUs: 5_000_000n,
    toUs: 5_500_000n,
    onTime: (at) => times.push(at),
    onStatus: (status) => heard.push(status),
  });
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  };
  /** Moves both elements, then draws one frame. */
  const play = (soundAt: number, pictureAt = soundAt) => {
    sound.at(soundAt);
    picture.at(pictureAt);
    t.mock.timers.tick(16);
  };
  const start = async () => {
    for (const media of [picture, sound]) media.loaded();
    for (const media of [picture, sound]) media.seeked();
    await settle();
  };
  return { picture, sound, heard, times, playback, settle, play, start, timers: t.mock.timers };
}
const stopped = (...media: FakeMedia[]) => media.every(({ paused }) => paused);

test("both start together, only when both are at the start of the range", async (t) => {
  const { picture, sound, heard, settle } = setup(t);
  picture.loaded(4);
  assert.deepEqual([picture.seeks, sound.seeks], [[], []]);
  sound.loaded();
  assert.deepEqual([picture.seeks, sound.seeks], [[5], [5]]);
  picture.seeked(4);
  await settle();
  assert.deepEqual([picture.plays, sound.plays, heard.length], [0, 0, 0]);
  sound.seeked();
  assert.deepEqual([picture.plays, sound.plays], [1, 1]);
  assert.deepEqual(heard, [], "nothing claims to play before the browser accepts it");
  await settle();
  assert.deepEqual(heard, ["playing"]);
});

test("the sound is the clock, and both stop at the exclusive end", async (t) => {
  const { picture, sound, heard, times, play, start } = setup(t);
  await start();
  play(5.25);
  assert.equal(times.at(-1), 5_250_000n);
  play(5.499999);
  assert.equal(stopped(picture, sound), false);
  play(5.5);
  assert.equal(times.at(-1), 5_500_000n);
  assert.equal(stopped(picture, sound), true);
  assert.deepEqual(heard, ["playing", "ended"]);
  const count = times.length;
  play(5.6);
  assert.equal(times.length, count);
});

test("a hidden page without animation frames still stops at the end", async (t) => {
  const { picture, sound, heard, start } = setup(t);
  await start();
  sound.at(5.51);
  sound.fire("timeupdate");
  assert.equal(stopped(picture, sound), true);
  assert.equal(heard.at(-1), "ended");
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
  assert.deepEqual([picture.seeks.length, sound.seeks.length], [1, 1]);

  play(5.4, 5.1);
  assert.equal(stopped(picture, sound), true);
  assert.equal(picture.seeks.at(-1), 5.4);
  assert.equal(sound.seeks.length, 1, "the sound is never moved");
  sound.readyState = 4;
  picture.seeked(4);
  await settle();
  assert.equal(stopped(picture, sound), false);
  assert.equal(picture.playbackRate, 1);
  assert.deepEqual(heard, ["playing", "loading", "playing"]);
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
    assert.deepEqual([picture.preload, sound.preload], ["auto", "auto"]);
    await settle();
    assert.equal(sound.plays, 1);
    all[stalled].readyState = 3;
    all[stalled].fire("canplay");
    await settle();
    assert.equal(stopped(picture, sound), false);
    assert.equal(heard.at(-1), "playing");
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

test("stopping while the browser still decides leaves no sound", async (t) => {
  const { picture, sound, heard, playback, settle } = setup(t);
  for (const media of [picture, sound]) media.loaded();
  for (const media of [picture, sound]) media.seeked();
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
  const second = playSourceRange({
    picture,
    sound,
    fromUs: 20_000_000n,
    toUs: 21_000_000n,
    onTime: () => undefined,
    onStatus: (status) => heard.push(status),
  });
  assert.equal(sound.seeks.at(-1), 20);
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
      sound.at(5.2);
      sound.ended = true;
      sound.fire("ended");
      assert.ok(picture.paused);
    },
  ],
  [
    "a sound shorter than the cut",
    ({ sound, picture }) => {
      sound.duration = 5.3;
      picture.loaded();
      sound.loaded();
    },
  ],
  [
    "a sound without a known duration",
    ({ sound, picture }) => {
      sound.duration = NaN;
      picture.loaded();
      sound.loaded();
    },
  ],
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
  const { picture, sound, heard, times, play, start } = setup(t, (video, audio) => {
    audio.duration = 5.4995;
    video.duration = 5.48;
  });
  await start();
  picture.ended = true;
  play(5.49, 5.48);
  assert.equal(heard.at(-1), "playing");
  sound.at(5.4995);
  sound.ended = true;
  sound.fire("ended");
  assert.equal(heard.at(-1), "ended");
  assert.equal(times.at(-1), 5_500_000n);
});
