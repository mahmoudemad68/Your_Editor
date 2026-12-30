import type { SilenceCut } from "../../silence-contract";
import { SPEECH_SAMPLE_RATE, type SpeechSlice } from "../../speech-slice";
import type { TimelineClipData } from "./time";

/** One proposed cut, with the clip that the proposal belongs to. */
export type AuditionCut = Pick<SilenceCut, "id" | "timeline" | "source"> & { clipId: string };

export type AuditionStatus =
  | "loading"
  | "playing"
  /** The browser wants a key press or a click before it plays sound. */
  | "blocked"
  | "failed"
  /** The source has no extracted speech or no proxy, so there is nothing to hear. */
  | "unavailable"
  /** Nothing proves how the proxy's picture lies next to the speech, so they cannot be paired. */
  | "unverified"
  /** The source has no picture for the whole cut. */
  | "uncovered"
  /** The browser does not say which frames it shows, so nothing proves that the picture moves. */
  | "no-frames"
  /** Longer than one answer of the speech route. */
  | "too-long"
  /** The cut is not one stretch of the clip's source at normal speed. */
  | "unsupported";

export interface CutAudition {
  readonly cutId: string;
  readonly status: AuditionStatus;
}

/** Source time [fromUs, toUs) of a cut, and the timeline time where it starts. */
export interface AuditionRange {
  readonly fromUs: bigint;
  readonly toUs: bigint;
  readonly timelineFromUs: bigint;
}

const TIME = /^(?:0|[1-9][0-9]*)$/;

/**
 * Maps the timeline range of a cut into the source of its clip. The proposal names both ranges, so
 * they must agree: a gap, another clip, a changed speed or an older timeline gives null, never a
 * guess.
 */
export function auditionRange(clip: TimelineClipData, cut: AuditionCut): AuditionRange | null {
  const texts = [
    clip.timelineStartUs,
    clip.inPoint,
    clip.outPoint,
    cut.timeline.startUs,
    cut.timeline.endUs,
    cut.source.startUs,
    cut.source.endUs,
  ];
  if (clip.id !== cut.clipId || !clip.sourceId || !texts.every((text) => TIME.test(text)))
    return null;
  const [clipStart, sourceIn, sourceOut, start, end, sourceStart, sourceEnd] = texts.map(
    BigInt,
  ) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  const fromUs = sourceIn + (start - clipStart);
  const toUs = sourceIn + (end - clipStart);
  return start < end &&
    fromUs >= sourceIn &&
    toUs <= sourceOut &&
    toUs <= BigInt(Number.MAX_SAFE_INTEGER) &&
    fromUs === sourceStart &&
    toUs === sourceEnd
    ? { fromUs, toUs, timelineFromUs: start }
    : null;
}

/** The part of a media element that the playback uses, so a test can control its time. */
export type AuditionMedia = Pick<
  HTMLMediaElement,
  | "buffered"
  | "currentTime"
  | "duration"
  | "ended"
  | "error"
  | "paused"
  | "preload"
  | "readyState"
  | "seeking"
  | "pause"
  | "play"
> &
  Pick<EventTarget, "addEventListener" | "removeEventListener"> &
  Partial<Pick<HTMLVideoElement, "requestVideoFrameCallback" | "cancelVideoFrameCallback">>;

const HAVE_METADATA = 1;
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
/** One frame of the 30 fps proxy, in seconds. */
const PROXY_FPS = 30;
const FRAME = 1 / PROXY_FPS;
/** The sound starts, and starts again, this far behind the picture: about one frame. */
const LEAD = 0.036;
/**
 * The sound stops this long before the end of the frame on the screen. A browser needs a moment to
 * stop it, and reports its time a little late.
 */
const GUARD = 0.02;
/**
 * A picture this far ahead waits for the sound: some browsers start the sound device late. The speed
 * of the picture is never changed, because WebKit then loads it again.
 */
const AHEAD = 0.05;
/** And goes on when it is this far ahead, because it too needs a moment to start. */
const REJOIN = 0.04;
/** Frames that a browser neither showed nor counted, when they are more than a slow one drops. */
const LEFT_OUT = 2.5;
/**
 * A picture that shows no new frame for this long is put in place again and waits for its data.
 * Firefox lets its clock run on in a stall, and jumps over the frames when the data comes.
 */
const STALL_MS = 250;
/** A picture this far ahead of the sound has run away, and is moved back. It is never moved ahead. */
const RUNAWAY = 6 * FRAME;
/** WebKit says that it waits for data at each play(), also when it has the data. */
const START_MS = 150;
/** Some files give every frame a time that is this many frames late. */
const MAX_LABEL_FRAMES = 3;
/** Before the picture starts it has this much data ahead, in seconds, or all up to its end. */
const ENOUGH = 1;
/** With less than this it stops, before it runs dry: Firefox shows no frames of the last 0.4 s. */
const LOW = 0.5;
/** Browsers round the length of a file. This is less than the shortest cut. */
const LENGTH_TOLERANCE = 0.005;
/** How long the sound may wait at one place, for data or for the picture. */
const WAIT_LIMIT_MS = 20_000;
/** A shorter wait is not worth a message. */
const NOTICE_MS = 250;
/** How often loading is checked, because the events of a stall are not reliable. */
const LOAD_CHECK_MS = 100;
/** How long the first start waits for more than one frame. Some browsers load no more by then. */
const PREROLL_MS = 500;
/** How long the frame of a seek may take to be reported, before the picture starts without it. */
const PLACING_MS = 1_000;
/** How long a browser that got no more data is still waited for, when it has a little. */
const STAGNANT_MS = 2_000;
/** Without frames and events, the two are compared at least this often. */
const CHECK_MS = 100;
/** A sound that stands still this long without a reason is started again. A device can need 2 s. */
const STUCK_MS = 4_000;
/** How long the last frame may take to appear after all was heard. */
const END_LIMIT_MS = 2_000;
/**
 * Firefox moves its clock in steps of 40 ms. In between the time goes on here, but not for long. A
 * sound that has not begun to move again is given less.
 */
const STEP = 0.06;
const FIRST_STEP = 0.03;
/** A clock that moves this far at once is such a coarse one. */
const COARSE = 0.025;
/** The most that a browser is thought to play after a pause, or to need before a start is heard. */
const MAX_DELAY = 0.1;
/** A start is judged this long after it, in seconds. Chrome's clock is wrong until then. */
const SETTLED = 0.15;

const PROGRESS = [
  "loadedmetadata",
  "loadeddata",
  "progress",
  "seeked",
  "canplay",
  "canplaythrough",
] as const;
/** The picture has nothing more to show for now, or is about to show something else. */
const INTERRUPTIONS = ["waiting", "stalled", "seeking"] as const;

/** Where the data that the player is in ends, or null when the browser does not know. */
function dataUntil({ buffered, currentTime }: AuditionMedia): number | null {
  for (let i = 0; i < buffered.length; i++)
    if (buffered.start(i) <= currentTime + 0.01 && buffered.end(i) >= currentTime)
      return buffered.end(i);
  return null;
}

/** A frame that the browser has shown: how many it was, and where it starts in the picture's file. */
interface ShownFrame {
  readonly count: number;
  readonly at: number;
}

/**
 * Plays one source range of a silent picture and its separate sound together, once.
 *
 * The sound is a file that holds the range and nothing else, so what follows a cut cannot be heard,
 * however late this code runs. It is also the clock. Its time zero is its first sample, and the
 * picture's time zero is `originUs`; every comparison is made in source time.
 *
 * The sound never passes the end of the last frame that the browser reported as shown. The clock of
 * the picture is no proof: it can run on while the screen stands still. So the sound begins once new
 * frames appear, about one frame behind them, and stops inside the frame on which the picture stops.
 * What starts at the same source time is then on both sides of a stall or on neither. No part of the
 * picture is skipped to catch up; what a browser left out by itself is shown after all, or the range
 * fails. The picture stops on the last frame of the range, and the range is over when the sound has
 * ended by itself and that frame was shown too. The returned handle belongs to this range only:
 * after `stop` it reports nothing.
 */
export function playSourceRange({
  picture,
  sound,
  speech,
  fromUs,
  toUs,
  originUs,
  onTime,
  onStatus,
}: {
  picture: AuditionMedia;
  /** Holds the file of `speech`. */
  sound: AuditionMedia;
  speech: Pick<SpeechSlice, "firstSample" | "samples">;
  fromUs: bigint;
  toUs: bigint;
  /** Source time of the picture's first frame, as the inspection proved it. */
  originUs: bigint;
  /** Source time of the sound, never outside the range. */
  onTime: (sourceUs: bigint) => void;
  /** "ended" means that the range was heard to its end, or that the browser paused it. */
  onStatus: (status: "loading" | "playing" | "blocked" | "no-frames" | "failed" | "ended") => void;
}): { stop(): void; resume(): boolean } {
  const both = [picture, sound];
  const { preload } = picture;
  const origin = Number(originUs) / 1_000_000,
    from = Number(fromUs) / 1_000_000 - origin,
    end = Number(toUs) / 1_000_000,
    firstSample = speech.firstSample / SPEECH_SAMPLE_RATE,
    length = speech.samples / SPEECH_SAMPLE_RATE;
  /** Start of the frame that is shown at a time of the picture's file. */
  const frameStart = (at: number) => Math.floor(at * PROXY_FPS + 0.001) / PROXY_FPS;
  /** The picture's own time of the last frame that starts inside the range. */
  let lastFrame =
    (Math.ceil(Number((toUs - originUs) * BigInt(PROXY_FPS)) / 1_000_000) - 1) / PROXY_FPS;
  let phase: "loading" | "playing" | "blocked" | "over" = "loading";
  let placed = false;
  /** The picture has been stopped on the last frame. The last samples may still sound. */
  let closing = false;
  let told: "loading" | "playing" | "blocked" = "loading";
  // A play() that a later pause interrupted must not report anything.
  let attempt = 0;

  // The sound.
  /** It waits for the picture. */
  let silent = true;
  /** Its own time when it last changed, and when that was. */
  let step = { time: 0, at: 0, moving: false };
  /** Its time less the time of day. */
  let line = -Infinity;
  /** It has at least got this far, although the browser may still report less. */
  let reached = 0;
  let resumedFrom = 0;
  /** It has moved once, so its device is open. That can take two seconds. */
  let opened = false;
  /** What it played after its last pause. Chrome tells only when it goes on. */
  let overrun = 0;
  /** Its last start, and how much later than asked that was heard. The first one also opens it. */
  let spoke = { time: 0, at: 0, judged: true },
    delay = 0;

  // The picture.
  /** It waits for the sound. */
  let waits = false;
  /** When it was last asked for frames or showed one. */
  let aliveAt = 0;
  /** It is about to run out of data, and has been stopped. The sound goes on to the same frame. */
  let dry = false;
  /** What was on the screen when this attempt began. Only a later frame proves that it moves. */
  let before: ShownFrame | null = null;
  let shown: ShownFrame | null = null;
  let moves = false;
  /** This attempt began without a frame to compare with, so the picture first has to show two. */
  let blind = false;
  /** The last frame of the range was shown, after the others. */
  let lastSeen = false;
  /** Frames were left out that have not been heard. */
  let leftOut = false;
  /** Where the picture was last put, and whether its frame there is still to come. */
  let target = 0,
    placing = false,
    placedAt = 0;
  /**
   * How much later the reported time of a frame is than its place in the file. WebKit does not take
   * off what an MP4 file adds for reordered frames. The frame of a seek is known, and tells it.
   */
  let label: number | null = null;
  /** No frame of a seek has told it yet, only the clock of a picture that plays. */
  let guessed = true;
  let startedAt = -Infinity;
  let frameCallback = 0;

  /** The picture has been started once. */
  let begun = false;
  let preroll = false,
    prerollTimer: ReturnType<typeof setTimeout> | undefined;
  let data = { until: -1, at: 0 };
  /** Where the sound was when its wait began. */
  let waitsAt = -1;
  let frame = 0;
  let loadCheck: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let notice: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let endedAt = 0;

  function report(status: typeof told) {
    if (status !== told) onStatus((told = status));
  }

  /** Source time of the sound, in seconds. */
  function heard(): number {
    if (sound.ended) return end;
    const time = sound.currentTime,
      now = performance.now();
    if (time !== step.time) {
      // A coarse step can only be noticed late, so the greatest counts.
      const next = time - now / 1000;
      line = step.moving && time - step.time > COARSE ? Math.max(line, next) : next;
      step = { time, at: now, moving: !silent };
      opened ||= !silent;
      const since = (now - spoke.at) / 1000;
      if (!silent && !spoke.judged && since >= SETTLED) {
        spoke.judged = true;
        delay = Math.min(Math.max(0, since - (time - spoke.time)), MAX_DELAY);
      }
    }
    const since = opened && !silent && !sound.paused ? (now - step.at) / 1000 : 0;
    reached = Math.max(
      reached,
      step.moving
        ? since > 0
          ? Math.min(now / 1000 + line, time + STEP)
          : time
        : resumedFrom + Math.min(since, FIRST_STEP),
    );
    return firstSample + reached;
  }

  /** Source time that is on the screen. The clock only tells how long the last frame has been there. */
  function seen(): number {
    if (!shown) return -Infinity;
    return origin + Math.min(Math.max(picture.currentTime, shown.at), shown.at + FRAME);
  }

  /** How far the clock of the picture is ahead of the sound, whatever the screen shows. */
  const runsAhead = (at: number) => origin + picture.currentTime - at;

  /** The sound is still inside the last frame that was shown, or behind it. */
  const fits = (at: number) => shown !== null && at + GUARD < origin + shown.at + FRAME;

  /** Nothing of the range is left to be shown, so the rest of the sound needs no further frame. */
  const allShown = () => lastSeen || (shown !== null && frameStart(from) > lastFrame - FRAME / 2);

  function halt() {
    attempt += 1;
    silent = true;
    waits = dry = false;
    cancelAnimationFrame(frame);
    clearTimeout(watchdog);
    clearTimeout(loadCheck);
    for (const media of both) media.pause();
  }

  function finish(status: "no-frames" | "failed" | "ended" | null) {
    if (phase === "over") return;
    phase = "over";
    clearTimeout(limit);
    clearTimeout(notice);
    clearTimeout(prerollTimer);
    halt();
    picture.cancelVideoFrameCallback?.(frameCallback);
    // It read ahead for this range only.
    picture.preload = preload;
    for (const media of both) {
      for (const type of PROGRESS) media.removeEventListener(type, progress);
      media.removeEventListener("pause", paused);
      media.removeEventListener("play", resumed);
      media.removeEventListener("error", fail);
    }
    for (const type of INTERRUPTIONS) picture.removeEventListener(type, interrupted);
    sound.removeEventListener("waiting", starved);
    for (const type of ["playing", "timeupdate", "ended"]) sound.removeEventListener(type, follow);
    if (status) onStatus(status);
  }
  const fail = () => finish("failed");

  const progress = () => (phase === "playing" ? follow() : advance());

  function noticed() {
    clearTimeout(notice);
    notice = undefined;
  }

  /** The sound waits from now on. It is told after a moment, and it fails when it gets no further. */
  function limitWait() {
    // One wait can take several attempts.
    notice ??= setTimeout(() => {
      noticed();
      if (phase === "loading" || silent) report("loading");
    }, NOTICE_MS);
    // Only its own clock tells that it got further.
    if (waitsAt >= 0 && sound.currentTime < waitsAt + FRAME) return;
    waitsAt = sound.currentTime;
    clearTimeout(limit);
    limit = setTimeout(() => {
      if (phase === "loading" || (phase === "playing" && sound.currentTime < waitsAt + FRAME))
        fail();
    }, WAIT_LIMIT_MS);
  }

  /** What is on the screen counts no more. Only a later frame proves that the picture moves. */
  function look() {
    aliveAt = performance.now();
    before = shown;
    moves = leftOut = false;
  }

  /** Asks for every frame from now on, and drops one that is still to be reported. */
  function ask() {
    picture.cancelVideoFrameCallback!(frameCallback);
    const mine = (frameCallback = picture.requestVideoFrameCallback!((_now, frame) => {
      if (phase === "over" || mine !== frameCallback) return;
      ask();
      shows(frame);
      progress();
    }));
  }

  /**
   * Chrome does not report the frame of a seek that was on the screen already. Its clock can be half
   * a frame behind the frame that it shows, and a clock is never ahead of it by more than one.
   */
  function guessLabel(mediaTime: number): number {
    const late = (mediaTime - picture.currentTime) / FRAME;
    return late < 0.75 ? 0 : Math.ceil(late - 0.1);
  }

  function shows({ mediaTime, presentedFrames: count }: VideoFrameCallbackMetadata) {
    if (placing || (!begun && shown)) {
      // The frame of the last seek. One from before the seek can still be reported.
      const late = mediaTime - frameStart(picture.paused ? target : picture.currentTime);
      if (late < -FRAME / 2 || late > (MAX_LABEL_FRAMES + 0.5) * FRAME) return;
      if (picture.paused ? guessed || !begun : label === null) {
        guessed = !picture.paused;
        label = (guessed ? guessLabel(mediaTime) : Math.round(late / FRAME)) * FRAME;
        before = shown = null;
      }
      if (picture.paused && Math.abs(late - (label ?? 0)) > FRAME / 2) return;
      placing = false;
      if (closing) lastSeen = true;
    }
    const next = { count, at: mediaTime - (label ?? 0) };
    if (shown && !(count > shown.count && next.at > shown.at)) return;
    if (before && count > before.count && next.at > before.at) {
      const last = shown ?? before;
      leftOut ||=
        (next.at - last.at) / FRAME - (count - last.count) > LEFT_OUT ||
        next.at + origin - Math.max(last.at + origin, heard()) > RUNAWAY;
      // Not one that lies outside the range.
      moves ||= next.at >= frameStart(from) && next.at < lastFrame + FRAME / 2;
      lastSeen ||= moves && next.at > lastFrame - FRAME / 2;
    }
    before ??= next;
    shown = next;
    aliveAt = performance.now();
  }

  /** Puts the picture on a frame. What was shown before proves nothing about it. */
  function seekPicture(to: number) {
    shown = null;
    lastSeen = false;
    // Near the start of its frame: WebKit reports the place of the seek as the time of the frame.
    target = Math.min(to, frameStart(to) + FRAME / 4);
    placing = true;
    placedAt = performance.now();
    look();
    ask();
    picture.currentTime = target;
  }

  /** The next step of loading, if the media are ready for it. */
  function advance() {
    if (phase !== "loading") return;
    clearTimeout(loadCheck);
    if (!placed) {
      if (both.some((media) => media.readyState < HAVE_METADATA)) return;
      // Also refuses an unknown duration. The sound has to be the whole range and nothing else,
      // because its own end is the end of the range. The picture may miss its last frame.
      if (
        !(Math.abs(sound.duration - length) <= LENGTH_TOLERANCE) ||
        !(from >= 0 && picture.duration >= end - origin - FRAME)
      )
        return fail();
      placed = true;
      lastFrame = Math.min(
        lastFrame,
        (Math.ceil(picture.duration * PROXY_FPS - 0.1) - 1) / PROXY_FPS,
      );
      picture.preload = "auto";
      seekPicture(from);
      if (sound.currentTime !== 0) sound.currentTime = 0;
      prerollTimer = setTimeout(() => {
        preroll = true;
        advance();
      }, PREROLL_MS);
    }
    if (soundIsReady() && pictureIsReady()) return begin();
    loadCheck = setTimeout(advance, LOAD_CHECK_MS);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(advance);
  }

  function soundIsReady(): boolean {
    if (sound.seeking || sound.readyState < HAVE_CURRENT_DATA) return false;
    return (
      sound.readyState >= HAVE_FUTURE_DATA || (dataUntil(sound) ?? 0) >= length - LENGTH_TOLERANCE
    );
  }

  function pictureIsReady(): boolean {
    if (picture.seeking || picture.readyState < HAVE_CURRENT_DATA) return false;
    const until = dataUntil(picture),
      { currentTime } = picture,
      now = performance.now();
    // Its first frame has to be known, so that the next one is known to be new.
    if (!shown && now - placedAt < PLACING_MS) return false;
    if (until === null) return preroll || picture.readyState >= HAVE_FUTURE_DATA;
    if (until !== data.until) data = { until, at: now };
    return (
      until >= Math.min(currentTime + ENOUGH, lastFrame) ||
      (now - data.at >= STAGNANT_MS && until >= currentTime + 1.5 * LOW)
    );
  }

  /** The browser knows that the data of the picture ends soon, and before the range does. */
  function runsDry(): boolean {
    const until = dataUntil(picture);
    return until !== null && until < lastFrame && until < picture.currentTime + LOW;
  }

  function start(media: AuditionMedia) {
    const current = attempt;
    if (media === picture) startedAt = aliveAt = performance.now();
    media.play().then(
      () => {
        if (current === attempt && media === sound && !silent) report("playing");
      },
      (error: unknown) => {
        const name = (error as { name?: unknown } | null)?.name;
        // A pause() of ours interrupts a play() that has not begun yet. That is no failure.
        if (current !== attempt || name === "AbortError") return;
        if (name !== "NotAllowedError") return fail();
        phase = "blocked";
        halt();
        clearTimeout(limit);
        noticed();
        waitsAt = -1;
        // What was shown until the browser refused is shown again with the sound.
        seekPicture(heard() - origin);
        report("blocked");
      },
    );
  }

  /** Pauses the sound. What its device still plays counts as heard. */
  function hush() {
    heard();
    if (!silent && step.moving) reached = Math.min(reached + overrun, length);
    silent = true;
    sound.pause();
  }

  /** The sound stops until the picture has shown that it goes on. */
  function silence() {
    hush();
    look();
    limitWait();
  }

  /** The picture waits for the sound. */
  function rest() {
    waits = true;
    picture.pause();
  }

  function speak() {
    silent = false;
    noticed();
    const heldAt = sound.currentTime;
    line = -Infinity;
    start(sound);
    const { currentTime } = sound;
    overrun = Math.min((overrun + Math.max(0, currentTime - heldAt)) / 2, MAX_DELAY);
    step = { time: currentTime, at: performance.now(), moving: false };
    spoke = { time: currentTime, at: step.at, judged: !opened };
    resumedFrom = reached = Math.max(reached, currentTime);
    if (!opened && !waits && !closing) rest();
  }

  /**
   * Starts the picture, and lets the sound wait until it moves. A blocked browser accepts the sound
   * only inside a user action, so it is then asked at once, and paused before anything is heard.
   */
  function begin(asked = false) {
    clearTimeout(loadCheck);
    phase = "playing";
    begun = true;
    attempt += 1;
    if (asked) {
      start(sound);
      sound.pause();
    }
    if (closing) return follow();
    blind = shown === null;
    look();
    limitWait();
    start(picture);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
    follow();
  }

  /** Pauses both until there is data for both where they are now. */
  function reload() {
    hush();
    phase = "loading";
    halt();
    data = { until: -1, at: 0 };
    limitWait();
    advance();
  }

  /** The picture went where it should not be, or shows nothing new. It goes back to the sound. */
  function realign() {
    closing = false;
    hush();
    seekPicture(heard() - origin);
    reload();
  }

  /** The sound cannot be sure of the picture any more, so it does not wait for the next check. */
  function interrupted({ type }: Event) {
    if (phase !== "playing" || closing) return;
    // The frames still tell when it has stopped indeed.
    const own = type === "waiting" && performance.now() - startedAt < START_MS;
    if (!own && !silent && !allShown()) silence();
    follow();
  }

  /** The sound is in memory, so this is rare. */
  function starved() {
    if (phase === "playing" && !silent && !sound.ended && heard() < end - FRAME) reload();
  }

  /** The browser or a media key paused one of them, so the other stops too. */
  function paused(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || !media.paused || media.ended) return;
    if (media === sound ? silent : waits || dry || closing) return;
    finish("ended");
  }

  /** A browser can resume by itself an element that was paused just after its play(). */
  function resumed(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || (media === sound ? silent : waits || dry || closing)) media.pause();
  }

  /**
   * The picture has no end of its own here, so it is stopped at the last frame of the range. A
   * browser may draw another one when it pauses, and all of the clocks can be late, so it is also
   * placed there.
   */
  function close() {
    closing = true;
    waits = dry = false;
    picture.pause();
    target = lastFrame + FRAME / 4;
    placing = true;
    // The frames that were shown on the way here still count, so nothing is asked for again.
    picture.currentTime = target;
  }

  function tell() {
    const us = BigInt(
      Math.round((sound.ended ? end : firstSample + sound.currentTime) * 1_000_000),
    );
    onTime(us < fromUs ? fromUs : us > toUs ? toUs : us);
  }

  /** Runs for every frame, on every event of the sound and on the watchdog. */
  function follow() {
    if (phase !== "playing") return;
    // It ended by itself, but a file that broke off did not say so when it was loaded.
    if (sound.ended && sound.currentTime < length - LENGTH_TOLERANCE) return fail();
    const at = heard(),
      ahead = seen() - at;
    tell();
    if (sound.ended) {
      if (!closing) close();
      if (allShown()) return finish("ended");
      // The page was blocked. What was missed cannot be shown any more, but its last frame can.
      endedAt ||= performance.now();
      if (performance.now() - endedAt >= END_LIMIT_MS) return fail();
      return watch();
    }
    if (!closing) {
      const lead = runsAhead(at);
      if (leftOut || lead > RUNAWAY || (picture.ended && !allShown())) return realign();
      if (seen() - origin >= lastFrame - FRAME / 2) close();
      else if (!dry && runsDry()) {
        dry = true;
        picture.pause();
      } else if (dry) {
        // It waits for the sound to get there.
      } else if (waits && lead <= REJOIN && (silent || opened)) {
        waits = false;
        start(picture);
      } else if (!waits && lead > AHEAD && (moves || !blind)) rest();
    }
    if (silent) {
      if (dry) return reload();
      if (allShown() || (moves && ahead + delay >= LEAD && fits(at) && !picture.seeking)) speak();
      else if (performance.now() - aliveAt >= (closing ? PLACING_MS : STALL_MS)) return realign();
    } else if (!allShown() && !fits(at)) {
      silence();
      if (dry) return reload();
    }
    watch();
  }

  function tick() {
    follow();
    if (phase === "playing") frame = requestAnimationFrame(tick);
  }

  /**
   * Runs the next check in time by itself: before the sound leaves the frame on the screen, when it
   * may start, and when the picture is at its end. No frame or event has to come for it.
   */
  function watch() {
    clearTimeout(watchdog);
    if (phase !== "playing") return;
    const at = heard(),
      ahead = seen() - at;
    let left = CHECK_MS / 1000;
    if (!silent && !allShown() && shown) left = origin + shown.at + FRAME - GUARD - at;
    if (silent && moves && ahead + delay < LEAD) left = LEAD - delay - ahead;
    const lead = runsAhead(at);
    if (waits && !silent) left = Math.min(left, lead - REJOIN);
    // A millisecond more, so that it is above the limit then.
    if (!waits && !dry && !closing && (moves || !blind))
      left = Math.min(left, Math.max(0, AHEAD - lead) + 0.001);
    if (!closing && !picture.paused && shown)
      left = Math.min(left, lastFrame - FRAME / 2 - (seen() - origin));
    watchdog = setTimeout(
      () => {
        const still = !silent && !sound.ended && performance.now() - step.at >= STUCK_MS;
        if (phase === "playing" && still)
          // WebKit sometimes says that the sound plays, and never begins.
          return reload();
        follow();
      },
      Math.min(CHECK_MS, Math.max(1, Math.ceil(left * 1000))),
    );
  }

  if (!picture.requestVideoFrameCallback || !picture.cancelVideoFrameCallback) {
    phase = "over";
    onStatus("no-frames");
    return { stop() {}, resume: () => false };
  }
  for (const media of both) {
    for (const type of PROGRESS) media.addEventListener(type, progress);
    media.addEventListener("pause", paused);
    media.addEventListener("play", resumed);
    media.addEventListener("error", fail);
  }
  for (const type of INTERRUPTIONS) picture.addEventListener(type, interrupted);
  sound.addEventListener("waiting", starved);
  for (const type of ["playing", "timeupdate", "ended"]) sound.addEventListener(type, follow);
  if (both.some((media) => media.error)) fail();
  else {
    limitWait();
    advance();
  }

  return {
    stop: () => finish(null),
    /** Starts a blocked range. Call it directly from the user's key press or click. */
    resume() {
      if (phase !== "blocked") return false;
      begin(true);
      return true;
    },
  };
}
