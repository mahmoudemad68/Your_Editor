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
/**
 * A picture this far ahead waits for the sound: some browsers start the sound device late. The speed
 * of the picture is never changed, because WebKit then loads it again.
 */
const AHEAD = 1.5 * FRAME;
/** The sound waits for a picture this far behind, or for one that is out of data and behind at all. */
const BEHIND = 2 * FRAME;
/**
 * A picture this far ahead of a waiting sound moves, although no frame of it was reported. The page
 * may not be drawn at all.
 */
const UNSEEN = 6 * FRAME;
/** How long before its last frame a picture that runs is placed on it. */
const EARLY = 2 * FRAME;
/** A picture this far ahead is moved back instead. It is never moved ahead. */
const RESYNC = 0.25;
/** So is one that is this far ahead when the sound is about to begin, or at the end of the range. */
const LEAP = 3 * FRAME;
/** Browsers round the length of a file. This is less than the shortest cut. */
const LENGTH_TOLERANCE = 0.005;
const LOAD_TIMEOUT_MS = 20_000;
/** With this much data ahead, in seconds, a player is not out of data, whatever it reports. */
const ENOUGH = 0.5;
const STALL_CHECK_MS = 250;
/** How long the first start waits for more than one frame. Some browsers load no more by then. */
const PREROLL_MS = 500;
/** Without frames and events, the two are compared at least this often. */
const CHECK_MS = 100;
/** How often the end is checked once it is due, and how long the browser may take to report it. */
const END_CHECK_MS = 20;
const END_GRACE_MS = 500;
/** A sound that stands still this long without a reason is started again. */
const STUCK_MS = 2_000;
/** A shorter wait for the picture is not worth a message. */
const NOTICE_MS = 250;

const PROGRESS = ["loadedmetadata", "loadeddata", "seeked", "canplay", "canplaythrough"] as const;

/** Some browsers never report that a paused player has data again, although they have loaded it. */
function hasDataAhead({ buffered, currentTime, duration }: AuditionMedia): boolean {
  const until = Math.min(currentTime + ENOUGH, duration - FRAME);
  for (let i = 0; i < buffered.length; i++)
    if (buffered.start(i) <= currentTime && buffered.end(i) >= until) return true;
  return false;
}

function isDry(media: AuditionMedia): boolean {
  return !media.ended && media.readyState < HAVE_FUTURE_DATA && !hasDataAhead(media);
}

/**
 * Plays one source range of a silent picture and its separate sound together, once.
 *
 * The sound is a file that holds the range and nothing else, so what follows a cut cannot be heard,
 * however late this code runs. It is also the clock. Its time zero is its first sample, and the
 * picture's time zero is `originUs`; every comparison is made in source time.
 *
 * The one that is ahead waits for the other. So the sound begins once the picture has moved, and
 * when the picture stops for lack of data the sound stops too, until the picture has moved up to it.
 * No part of the picture is skipped to catch up. The picture stops on the last frame of the range,
 * and the range is over when the sound has ended by itself and the picture is there too. The
 * returned handle belongs to this range only: after `stop` it reports nothing.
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
  onStatus: (status: "loading" | "playing" | "blocked" | "failed" | "ended") => void;
}): { stop(): void; resume(): boolean } {
  const both = [picture, sound];
  const { preload } = picture;
  const origin = Number(originUs) / 1_000_000,
    end = Number(toUs) / 1_000_000,
    firstSample = speech.firstSample / SPEECH_SAMPLE_RATE,
    length = speech.samples / SPEECH_SAMPLE_RATE,
    /** The picture's own time of the last frame that starts inside the range. */
    lastFrame =
      (Math.ceil(Number((toUs - originUs) * BigInt(PROXY_FPS)) / 1_000_000) - 1) / PROXY_FPS;
  /** Source time of the sound, in seconds. */
  const heard = () => firstSample + sound.currentTime;
  let phase: "loading" | "playing" | "blocked" | "over" = "loading";
  let placed = false;
  /** The picture has shown the range. The last samples may still sound. */
  let shown = false;
  /** The one that is paused until the other has caught up with it. */
  let held: AuditionMedia | null = null;
  /**
   * The picture has shown a new frame since the sound began to wait. Its clock does not tell: WebKit
   * lets it run on for a moment when there is nothing to show, and then sets it back.
   */
  let moved = false;
  /** The first of them left out a part that was not heard yet. */
  let jumped = false;
  /** Where the sound was when the picture was last put next to it. */
  let alignedAt = -1;
  /** The file time of the last frame that was shown, or null when a seek has made it unknown. */
  let frameAt: number | null = null;
  let frameCallback = 0;
  let told: "loading" | "playing" | "blocked" = "loading";
  // Before the first play a browser may keep no more than the current frame, so after a while
  // that is enough.
  let needed = HAVE_FUTURE_DATA;
  let preroll: ReturnType<typeof setTimeout> | undefined;
  // A play() that a later pause interrupted must not report anything.
  let attempt = 0;
  let frame = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let stallCheck: ReturnType<typeof setTimeout> | undefined;
  /** Where the sound was when it last ran out of data. */
  let stalledAt = -1,
    overdue = false;
  // What the watchdog saw last, and for how long neither of them has moved since.
  let seenAt = -1,
    stuckMs = 0;

  function report(status: typeof told) {
    if (status !== told) onStatus((told = status));
  }

  function halt() {
    attempt += 1;
    held = null;
    cancelAnimationFrame(frame);
    clearTimeout(watchdog);
    clearTimeout(stallCheck);
    for (const media of both) media.pause();
  }

  function finish(status: "failed" | "ended" | null) {
    if (phase === "over") return;
    phase = "over";
    clearTimeout(timeout);
    clearTimeout(preroll);
    halt();
    picture.cancelVideoFrameCallback?.(frameCallback);
    // It read ahead for this range only.
    picture.preload = preload;
    for (const media of both) {
      for (const type of PROGRESS) media.removeEventListener(type, progress);
      media.removeEventListener("waiting", waiting);
      media.removeEventListener("pause", paused);
      media.removeEventListener("play", resumed);
      media.removeEventListener("error", fail);
    }
    sound.removeEventListener("playing", watch);
    sound.removeEventListener("timeupdate", follow);
    sound.removeEventListener("ended", follow);
    if (status) onStatus(status);
  }
  const fail = () => finish("failed");

  const progress = () => advance();

  /** The next step of loading, if the media are ready for it. */
  function advance(checked = false) {
    if (phase !== "loading") return;
    if (!placed) {
      if (both.some((media) => media.readyState < HAVE_METADATA)) return;
      const from = Number(fromUs) / 1_000_000 - origin;
      // Also refuses an unknown duration. The sound has to be the whole range and nothing else,
      // because its own end is the end of the range. The picture may miss its last frame.
      if (
        !(Math.abs(sound.duration - length) <= LENGTH_TOLERANCE) ||
        !(from >= 0 && picture.duration >= end - origin - FRAME)
      )
        return fail();
      placed = true;
      seekPicture(from);
      if (sound.currentTime !== 0) sound.currentTime = 0;
      picture.preload = "auto";
      preroll = setTimeout(() => {
        needed = HAVE_CURRENT_DATA;
        advance();
      }, PREROLL_MS);
      checkStall();
    }
    // The picture can be a frame shorter than the sound. It then stays on its last frame.
    const ready = (media: AuditionMedia) =>
      !media.seeking &&
      (media.readyState >= needed ||
        (media === picture && isDone()) ||
        (checked && media.readyState >= HAVE_CURRENT_DATA && hasDataAhead(media)));
    if (both.every(ready)) begin();
  }

  /** Fails a load, or a stall in which the sound gets no further, that takes too long. */
  function limitLoading() {
    clearTimeout(timeout);
    overdue = false;
    timeout = setTimeout(() => {
      overdue = true;
      if (phase === "loading") fail();
    }, LOAD_TIMEOUT_MS);
  }

  /** Asks again by itself while it waits, because the events of a stall are not reliable. */
  function checkStall() {
    clearTimeout(stallCheck);
    stallCheck = setTimeout(() => {
      checkStall();
      advance(true);
    }, STALL_CHECK_MS);
  }

  function start(media: AuditionMedia) {
    const current = attempt;
    media.play().then(
      () => {
        if (current !== attempt || media !== sound) return;
        if (held !== sound) report("playing");
      },
      (error: unknown) => {
        const name = (error as { name?: unknown } | null)?.name;
        // A pause() of ours interrupts a play() that has not begun yet. That is no failure.
        if (current !== attempt || name === "AbortError") return;
        if (name !== "NotAllowedError") return fail();
        phase = "blocked";
        halt();
        report("blocked");
      },
    );
  }

  /**
   * The picture's own time. After a stall the clock of WebKit can stand still for a moment while it
   * shows one frame after the other. It also reports frames up to two frames late.
   */
  const pictureAt = () => Math.max(picture.currentTime, (frameAt ?? 0) - 2 * FRAME);

  function seekPicture(to: number) {
    frameAt = null;
    picture.currentTime = to;
  }

  /** The first frame after a seek is only the place itself, so the one after it is the first move. */
  function shows(_now: number, { mediaTime }: { mediaTime: number }) {
    frameCallback = picture.requestVideoFrameCallback!(shows);
    // The report of a frame from before the seek can come late.
    if (
      Math.abs(mediaTime - picture.currentTime) < RESYNC ||
      (frameAt !== null && Math.abs(mediaTime - frameAt) < RESYNC)
    ) {
      if (frameAt !== null && mediaTime > frameAt) {
        if (!moved) jumped = mediaTime - frameAt > LEAP && mediaTime + origin > heard();
        moved = true;
      }
      frameAt = mediaTime;
    }
    follow();
  }

  function hold(media: AuditionMedia) {
    held = media;
    moved = jumped = false;
    media.pause();
    watch();
  }

  function release() {
    const media = held;
    held = null;
    if (media) start(media);
  }

  /** A browser can resume by itself an element that was paused just after its play(). */
  function resumed(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || media === held || (media === picture && shown)) media.pause();
  }

  /** The picture has nothing more to show. WebKit can say so of one that was moved back since. */
  const isDone = () => shown || (picture.ended && picture.currentTime >= picture.duration - FRAME);

  /**
   * Starts the picture, and lets the sound wait until it moves. A blocked browser accepts the sound
   * only inside a user action, so it is then asked at once, and paused before anything is heard.
   */
  function begin(asked = false) {
    clearTimeout(stallCheck);
    clearTimeout(preroll);
    phase = "playing";
    attempt += 1;
    if (asked || isDone()) start(sound);
    if (!isDone()) {
      start(picture);
      hold(sound);
    }
    frame = requestAnimationFrame(tick);
    watch();
  }

  /**
   * One of them is out of data. A picture goes on by itself as soon as the browser has enough of it.
   * The sound may reach the place where the picture stopped, and then waits.
   */
  function waiting(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || (media === picture && shown) || hasDataAhead(media)) return;
    // Nothing more is due from either of them. A browser can report this right before the end.
    if (media === picture || sound.ended || heard() >= end) return follow();
    reload();
  }

  /** Pauses both until both have data where they are now. */
  function reload() {
    phase = "loading";
    halt();
    needed = HAVE_FUTURE_DATA;
    if (sound.currentTime !== stalledAt) {
      stalledAt = sound.currentTime;
      limitLoading();
    } else if (overdue) return fail();
    report("loading");
    checkStall();
    advance();
  }

  /** The browser or a media key paused one of them, so the other stops too. */
  function paused(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || !media.paused || media.ended) return;
    if (media === held || (media === picture && shown)) return;
    finish("ended");
  }

  /**
   * The picture has no end of its own here, so it is stopped as soon as any of the clocks can. A
   * browser may draw the next frame when it pauses, and all of the clocks can be late, so the
   * picture is then placed on the last frame of the range.
   */
  function endPicture() {
    if (shown) return;
    shown = true;
    picture.pause();
    seekPicture(lastFrame + FRAME / 4);
    if (held === sound) release();
    held = null;
  }

  /** Runs for every frame, on every event of the sound and on the watchdog. */
  function follow() {
    if (phase !== "playing") return;
    // It ended by itself, but a file that broke off did not say so when it was loaded.
    if (sound.ended && sound.currentTime < length - LENGTH_TOLERANCE) return fail();
    const at = sound.ended ? end : heard(),
      atUs = BigInt(Math.round(at * 1_000_000));
    const ahead = pictureAt() + origin - at;
    // Early, because the next check can come later, and a browser can draw ahead of its clock.
    const last = pictureAt() >= Math.min(lastFrame, picture.duration) - EARLY,
      past = pictureAt() >= lastFrame;
    // Only the browser can have done that. After a stall it can leave out what it had no time to
    // show. The picture is moved back once for each place of the sound.
    const leapt =
      sound.currentTime !== alignedAt &&
      (held === sound && moved
        ? ahead > LEAP || (jumped && ahead > 0 && sound.currentTime > 0)
        : past && ahead > LEAP);
    // A picture that is still behind when all is heard goes on to its last frame. One that is ahead
    // waits first, and then WebKit sets a clock that ran on back to what it has shown.
    const due = ahead <= FRAME || (past && !leapt && ahead < RESYNC);
    if (last && (at >= end || (!picture.seeking && due))) endPicture();
    onTime(atUs < fromUs ? fromUs : atUs > toUs ? toUs : atUs);
    if (sound.ended && shown) return finish("ended");
    if (shown || at >= end || picture.seeking) return;
    // One that reports the end of the file too early shows nothing more until it is moved.
    if (ahead >= RESYNC || leapt || (picture.ended && !last)) {
      alignedAt = sound.currentTime;
      seekPicture(at - origin);
      reload();
    } else if (held === sound) {
      if (ahead >= (moved ? 0 : picture.requestVideoFrameCallback ? UNSEEN : FRAME / 4)) release();
    } else if (held) {
      // It needs a moment to move again.
      if (ahead <= FRAME) release();
    } else if (ahead > (last ? FRAME : AHEAD)) hold(picture);
    else if (ahead < -BEHIND || (ahead < 0 && isDry(picture))) hold(sound);
  }

  function tick() {
    follow();
    if (phase === "playing") frame = requestAnimationFrame(tick);
  }

  /**
   * A timer for the last frame and then for the end of the range, for a page that gets no frames
   * and late events. It is set again whenever the sound starts, because a stall moves the end, and
   * on its way it also keeps the two together.
   */
  function watch() {
    clearTimeout(watchdog);
    if (phase !== "playing") return;
    const place = () => sound.currentTime + pictureAt();
    const wasAt = place(),
      stopsIn = shown ? Infinity : lastFrame - EARLY - pictureAt(),
      left = held ? 0 : 1000 * Math.min(end - heard(), stopsIn),
      delay = left > 0 ? Math.min(Math.ceil(left), CHECK_MS) : END_CHECK_MS;
    if (wasAt !== seenAt) stuckMs = 0;
    seenAt = wasAt;
    watchdog = setTimeout(() => {
      follow();
      if (phase !== "playing") return;
      stuckMs = place() === wasAt ? stuckMs + delay : 0;
      if (stuckMs >= END_GRACE_MS && (shown || sound.ended)) {
        // All of it was heard, and only the browser's word for it or the last frames are missing.
        endPicture();
        onTime(toUs);
        return finish("ended");
      }
      if (stuckMs >= LOAD_TIMEOUT_MS) return fail();
      // WebKit sometimes says that the sound plays, and never begins.
      if (stuckMs >= STUCK_MS && held !== sound) return reload();
      if (stuckMs >= NOTICE_MS && held === sound) report("loading");
      watch();
    }, delay);
  }

  for (const media of both) {
    for (const type of PROGRESS) media.addEventListener(type, progress);
    media.addEventListener("waiting", waiting);
    media.addEventListener("pause", paused);
    media.addEventListener("play", resumed);
    media.addEventListener("error", fail);
  }
  if (picture.requestVideoFrameCallback) frameCallback = picture.requestVideoFrameCallback(shows);
  sound.addEventListener("playing", watch);
  sound.addEventListener("timeupdate", follow);
  sound.addEventListener("ended", follow);
  if (both.some((media) => media.error)) fail();
  else {
    limitLoading();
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
