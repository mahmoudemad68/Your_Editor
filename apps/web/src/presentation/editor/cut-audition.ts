import type { SilenceCut } from "../../silence-contract";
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
const FRAME = 1 / 30;
/** A picture this far from the sound is moved to it instead. */
const RESYNC = 0.25;
/** The extracted speech may be this much shorter than its source. */
const END_TOLERANCE_US = 100_000n;
const LOAD_TIMEOUT_MS = 20_000;

const PROGRESS = ["loadedmetadata", "loadeddata", "seeked", "canplay", "canplaythrough"] as const;

/**
 * Plays one source range of a silent picture and its separate sound together, once.
 *
 * The sound is the clock. Both elements are placed at the start and begin together when both have
 * data. If one runs out of data both pause, and both stop at the end of the range, which is
 * exclusive. The returned handle belongs to this range only: after `stop` it reports nothing.
 */
export function playSourceRange({
  picture,
  sound,
  fromUs,
  toUs,
  onTime,
  onStatus,
}: {
  picture: AuditionMedia;
  sound: AuditionMedia;
  fromUs: bigint;
  toUs: bigint;
  /** Source time of the sound, never outside the range. */
  onTime: (sourceUs: bigint) => void;
  /** "ended" means that the range was heard to its end, or that the browser paused it. */
  onStatus: (status: "loading" | "playing" | "blocked" | "failed" | "ended") => void;
}): { stop(): void; resume(): boolean } {
  const both = [picture, sound];
  let phase: "loading" | "playing" | "blocked" | "over" = "loading";
  let placed = false;
  // Before the first play a browser may keep no more than the current frame.
  let needed = HAVE_CURRENT_DATA;
  // A play() that a later pause interrupted must not report anything.
  let attempt = 0;
  let frame = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function halt() {
    attempt += 1;
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    for (const media of both) media.pause();
    picture.playbackRate = 1;
  }

  function finish(status: "failed" | "ended" | null) {
    if (phase === "over") return;
    phase = "over";
    halt();
    for (const media of both) {
      for (const type of PROGRESS) media.removeEventListener(type, advance);
      media.removeEventListener("waiting", wait);
      media.removeEventListener("pause", paused);
      media.removeEventListener("error", fail);
    }
    sound.removeEventListener("timeupdate", follow);
    sound.removeEventListener("ended", follow);
    if (status) onStatus(status);
  }
  const fail = () => finish("failed");

  /** The next step of loading, if the media are ready for it. */
  function advance() {
    if (phase !== "loading") return;
    if (!placed) {
      if (both.some((media) => media.readyState < HAVE_METADATA)) return;
      const soundUs = sound.duration * 1_000_000;
      // Also refuses an unknown duration. Playing past the end would be silence without a cause.
      if (!(soundUs >= Number(toUs - END_TOLERANCE_US)) || soundUs <= Number(fromUs)) return fail();
      placed = true;
      for (const media of both) media.currentTime = Number(fromUs) / 1_000_000;
    }
    // The picture can be a frame shorter than the sound. It then stays on its last frame.
    if (
      both.every(
        (media) =>
          !media.seeking && (media.readyState >= needed || (media === picture && media.ended)),
      )
    )
      begin();
  }

  /** Calls both play() at once, because a blocked browser accepts them only inside a user action. */
  function begin() {
    clearTimeout(timeout);
    phase = "playing";
    const current = ++attempt;
    void Promise.all([sound.play(), picture.ended ? null : picture.play()]).then(
      () => {
        if (current !== attempt) return;
        onStatus("playing");
        tick();
      },
      (error: unknown) => {
        if (current !== attempt) return;
        if ((error as { name?: unknown } | null)?.name !== "NotAllowedError") return fail();
        phase = "blocked";
        halt();
        onStatus("blocked");
      },
    );
  }

  /** Out of data: pauses both, and lets the browser read ahead while they are paused. */
  function wait() {
    if (phase !== "playing") return;
    phase = "loading";
    halt();
    needed = HAVE_FUTURE_DATA;
    for (const media of both) media.preload = "auto";
    timeout = setTimeout(fail, LOAD_TIMEOUT_MS);
    onStatus("loading");
    advance();
  }

  /** The browser or a media key paused one of them, so the other stops too. */
  function paused(event: Event) {
    const media = event.target as unknown as AuditionMedia;
    if (phase === "playing" && media.paused && !media.ended) finish("ended");
  }

  /** Also runs on timeupdate, because a hidden page gets no animation frames. */
  function follow() {
    if (phase !== "playing") return;
    const at = BigInt(Math.round(sound.currentTime * 1_000_000));
    if (at >= toUs || sound.ended) {
      const heard = at >= toUs - END_TOLERANCE_US;
      if (heard) onTime(toUs);
      return finish(heard ? "ended" : "failed");
    }
    onTime(at > fromUs ? at : fromUs);
    if (picture.ended || picture.seeking) return;
    const ahead = picture.currentTime - sound.currentTime;
    const distance = Math.abs(ahead);
    if (distance >= RESYNC) {
      picture.currentTime = sound.currentTime;
      wait();
    } else if (distance > FRAME) {
      const rate = ahead > 0 ? 0.9 : 1.1;
      if (picture.playbackRate !== rate) picture.playbackRate = rate;
    } else if (distance < FRAME / 4 && picture.playbackRate !== 1) picture.playbackRate = 1;
  }

  function tick() {
    follow();
    if (phase === "playing") frame = requestAnimationFrame(tick);
  }

  for (const media of both) {
    for (const type of PROGRESS) media.addEventListener(type, advance);
    media.addEventListener("waiting", wait);
    media.addEventListener("pause", paused);
    media.addEventListener("error", fail);
  }
  sound.addEventListener("timeupdate", follow);
  sound.addEventListener("ended", follow);
  if (both.some((media) => media.error)) fail();
  else {
    timeout = setTimeout(fail, LOAD_TIMEOUT_MS);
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
