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
  | "playbackRate"
  | "preload"
  | "readyState"
  | "seeking"
  | "pause"
  | "play"
> &
  Pick<EventTarget, "addEventListener" | "removeEventListener">;

const HAVE_METADATA = 1;
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
/** One frame of the 30 fps proxy, in seconds. A larger difference changes the picture's speed. */
const PROXY_FPS = 30;
const FRAME = 1 / PROXY_FPS;
/**
 * A picture this far ahead waits for the sound, and one this far behind hurries, which nobody
 * hears because it is muted. Some browsers start the sound device or the picture late.
 */
const FAR = 3 * FRAME;
const HURRY = 1.5;
/** How long before its last frame a picture that runs is placed on it. */
const EARLY = 2 * FRAME;
/** A picture this far from the sound is moved to it instead. */
const RESYNC = 0.25;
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

const PROGRESS = ["loadedmetadata", "loadeddata", "seeked", "canplay", "canplaythrough"] as const;

/** Some browsers never report that a paused player has data again, although they have loaded it. */
function hasDataAhead({ buffered, currentTime, duration }: AuditionMedia): boolean {
  const until = Math.min(currentTime + ENOUGH, duration - FRAME);
  for (let i = 0; i < buffered.length; i++)
    if (buffered.start(i) <= currentTime && buffered.end(i) >= until) return true;
  return false;
}

/**
 * Plays one source range of a silent picture and its separate sound together, once.
 *
 * The sound is a file that holds the range and nothing else, so what follows a cut cannot be heard,
 * however late this code runs. It is also the clock. Its time zero is its first sample, and the
 * picture's time zero is `originUs`; every comparison is made in source time.
 *
 * Both elements begin together when both have data. If one runs out of data both pause. The picture
 * stops on the last frame of the range, and the range is over when the sound has ended by itself.
 * The returned handle belongs to this range only: after `stop` it reports nothing.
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
  /** The picture is paused until the sound has caught up with it. */
  let held = false;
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
  // What the watchdog saw last, and for how long nothing has changed since.
  let seenAt = -1,
    stuckMs = 0;

  function halt() {
    attempt += 1;
    held = false;
    cancelAnimationFrame(frame);
    clearTimeout(watchdog);
    clearTimeout(stallCheck);
    for (const media of both) media.pause();
    picture.playbackRate = 1;
  }

  function finish(status: "failed" | "ended" | null) {
    if (phase === "over") return;
    phase = "over";
    clearTimeout(timeout);
    clearTimeout(preroll);
    halt();
    // It read ahead for this range only.
    picture.preload = preload;
    for (const media of both) {
      for (const type of PROGRESS) media.removeEventListener(type, progress);
      media.removeEventListener("waiting", wait);
      media.removeEventListener("pause", paused);
      media.removeEventListener("error", fail);
    }
    picture.removeEventListener("play", resumed);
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
      picture.currentTime = from;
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
        (media === picture && media.ended) ||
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

  /**
   * Plays the picture. A pause() of ours, to hold or to end it, interrupts a play() that has not
   * begun yet. That is no failure: the sound goes on.
   */
  const playPicture = () =>
    picture.play().catch((error: unknown) => {
      if ((error as { name?: unknown } | null)?.name !== "AbortError") throw error;
    });

  /** A browser can resume by itself a picture that was paused just after its play(). */
  function resumed() {
    if (phase !== "playing" || shown || held) picture.pause();
  }

  /** Calls both play() at once, because a blocked browser accepts them only inside a user action. */
  function begin() {
    clearTimeout(stallCheck);
    clearTimeout(preroll);
    phase = "playing";
    const current = ++attempt;
    void Promise.all([sound.play(), shown || picture.ended ? null : playPicture()]).then(
      () => {
        if (current === attempt) onStatus("playing");
      },
      (error: unknown) => {
        if (current !== attempt) return;
        if ((error as { name?: unknown } | null)?.name !== "NotAllowedError") return fail();
        phase = "blocked";
        halt();
        onStatus("blocked");
      },
    );
    // Not only once both have begun: one of them can begin much later than the other.
    frame = requestAnimationFrame(tick);
    watch();
  }

  /** Out of data: pauses both, and lets the browser read ahead while they are paused. */
  function wait(event?: Event) {
    if (phase !== "playing") return;
    const media = event?.target as unknown as AuditionMedia | undefined;
    if (media && ((media === picture && shown) || hasDataAhead(media))) return;
    // Nothing more is due from either of them. A browser can report this right before the end.
    if (sound.ended || heard() >= end) return follow();
    phase = "loading";
    halt();
    needed = HAVE_FUTURE_DATA;
    if (sound.currentTime !== stalledAt) {
      stalledAt = sound.currentTime;
      limitLoading();
    } else if (overdue) return fail();
    onStatus("loading");
    checkStall();
    advance();
  }

  /** The browser or a media key paused one of them, so the other stops too. */
  function paused(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase !== "playing" || !media.paused || media.ended) return;
    if (media === picture && (shown || held)) return;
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
    picture.currentTime = lastFrame + FRAME / 4;
  }

  /** Continues a picture that waited. Its first play() was accepted, so this one needs no action. */
  function release() {
    held = false;
    const current = attempt;
    playPicture().catch(() => {
      if (current === attempt) fail();
    });
  }

  /** Runs for every frame, on every event of the sound and on the watchdog. */
  function follow() {
    if (phase !== "playing") return;
    if (sound.ended) {
      endPicture();
      // It ended by itself, but a file that broke off did not say so when it was loaded.
      if (sound.currentTime < length - LENGTH_TOLERANCE) return fail();
      onTime(toUs);
      return finish("ended");
    }
    const at = heard(),
      atUs = BigInt(Math.round(at * 1_000_000));
    const ahead = picture.currentTime + origin - at;
    // Early, because the next check can come later, and a browser can draw ahead of its clock.
    if (
      at >= end ||
      (!picture.seeking && ahead < RESYNC && picture.currentTime >= lastFrame - EARLY)
    )
      endPicture();
    onTime(atUs < fromUs ? fromUs : atUs > toUs ? toUs : atUs);
    if (shown || picture.seeking) return;
    const distance = Math.abs(ahead);
    if (distance >= RESYNC) {
      // The picture can only have ended this early if the browser moved it.
      if (picture.ended && ahead < 0) return;
      picture.currentTime = at - origin;
      wait();
    } else if (picture.ended) return;
    else if (held) {
      // It needs a moment to move again.
      if (ahead <= FRAME / 2) release();
    } else if (ahead > FAR) {
      held = true;
      picture.pause();
      watch();
    } else if (distance > FRAME) {
      const hurry = ahead < -FAR || (ahead < 0 && picture.playbackRate === HURRY);
      const rate = hurry ? HURRY : ahead > 0 ? 0.9 : 1.1;
      if (picture.playbackRate !== rate) picture.playbackRate = rate;
    } else if (
      picture.playbackRate !== 1 &&
      (distance < FRAME / 4 || picture.playbackRate === HURRY)
    )
      picture.playbackRate = 1;
  }

  function tick() {
    follow();
    if (phase === "playing") frame = requestAnimationFrame(tick);
  }

  /**
   * A timer for the last frame and then for the end of the range, for a page that gets no frames
   * and late events. It is set again whenever the sound starts, because a stall moves the end, and
   * on its way it also keeps the picture with the sound.
   */
  function watch() {
    clearTimeout(watchdog);
    if (phase !== "playing") return;
    const wasAt = sound.currentTime,
      stopsIn = shown || held ? Infinity : lastFrame - EARLY - picture.currentTime,
      left = held ? 0 : 1000 * Math.min(end - heard(), stopsIn),
      delay = left > 0 ? Math.min(Math.ceil(left), CHECK_MS) : END_CHECK_MS;
    if (wasAt !== seenAt) stuckMs = 0;
    seenAt = wasAt;
    watchdog = setTimeout(() => {
      follow();
      if (phase !== "playing") return;
      stuckMs = sound.currentTime === wasAt ? stuckMs + delay : 0;
      if (shown && stuckMs >= END_GRACE_MS) {
        // All of it was heard, and only the browser's word for it is missing.
        onTime(toUs);
        return finish("ended");
      }
      if (stuckMs >= LOAD_TIMEOUT_MS) return fail();
      watch();
    }, delay);
  }

  for (const media of both) {
    for (const type of PROGRESS) media.addEventListener(type, progress);
    media.addEventListener("waiting", wait);
    media.addEventListener("pause", paused);
    media.addEventListener("error", fail);
  }
  picture.addEventListener("play", resumed);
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
      begin();
      return true;
    },
  };
}
