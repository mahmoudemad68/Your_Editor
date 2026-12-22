import {
  clampUs,
  frameAt,
  frameUs,
  snapToFrame,
  stepFrameIndex,
  type FrameRate,
} from "../editor/time";
import type { PlayerClock } from "./player-clock";

const US = 1_000_000;

function nearestFrame(seconds: number, rate: FrameRate): bigint {
  const numerator = 2n * BigInt(Math.round(seconds * US)) * BigInt(rate.numerator);
  const denominator = BigInt(rate.denominator) * BigInt(US);
  return (numerator + denominator) / (2n * denominator);
}

/**
 * Index of the frame that contains a reported media time. Browsers report either the frame's start,
 * which a container may have rounded slightly early, or, in Firefox after a seek, the requested
 * time, here the frame's centre. Rounding down with a quarter-frame tolerance reads both correctly.
 */
function containingFrame(seconds: number, rate: FrameRate): bigint {
  const numerator = 4n * BigInt(Math.round(seconds * US)) * BigInt(rate.numerator);
  const denominator = BigInt(rate.denominator) * BigInt(US);
  return (numerator + denominator) / (4n * denominator);
}

/**
 * Index of the last frame of a constant-rate video. A proxy holds a whole number of frames, but
 * its container may round the duration to a millisecond, so the count is the nearest integer.
 */
export function lastFrameIndex(durationSeconds: number, rate: FrameRate): bigint {
  const count = nearestFrame(durationSeconds, rate);
  return count > 1n ? count - 1n : 0n;
}

/**
 * Media time, in seconds, at the centre of a frame. Browsers may round a seek slightly early or
 * late; aiming at the frame's start could therefore show its neighbour, aiming at its centre
 * cannot.
 */
export function frameCentreSeconds(index: bigint, rate: FrameRate): number {
  return Number((frameUs(index, rate) + frameUs(index + 1n, rate)) / 2n) / US;
}

export interface VideoFrames {
  /** Pauses and moves whole frames from the shown frame, clamped to the first and last frame. */
  step(frames: number): void;
  /** Plays or pauses. Playing from the last frame starts again from the first. */
  toggle(): void;
  dispose(): void;
}

/**
 * Keeps a constant-rate video element and a player clock on the same frame, in both directions.
 * `onReady` receives the last frame index once the video can be stepped, and null when it cannot.
 */
export function driveVideoFrames(
  video: HTMLVideoElement,
  clock: PlayerClock,
  rate: FrameRate,
  onReady: (lastFrame: bigint | null) => void,
): VideoFrames {
  let last: bigint | null = null;
  // A seek was requested and has not settled. Frames presented meanwhile are older than the clock.
  let seeking = false;
  let callback = 0;
  // Baseline 2024: older browsers follow currentTime once per animation frame instead.
  const presentsFrames: boolean = "requestVideoFrameCallback" in video;

  function show(us: bigint) {
    if (last !== null && !seeking) clock.publish(clampUs(us, frameUs(last, rate)));
  }

  function followFrames() {
    callback = video.requestVideoFrameCallback((_now, frame) => {
      show(frameUs(containingFrame(frame.mediaTime, rate), rate));
      followFrames();
    });
  }

  function followTime() {
    show(snapToFrame(BigInt(Math.round(video.currentTime * US)), rate));
    callback = video.paused ? 0 : requestAnimationFrame(followTime);
  }

  function measure() {
    if (video.readyState < 1 || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const first = last === null;
    last = lastFrameIndex(video.duration, rate);
    onReady(last);
    // Applies a seek made before the video loaded, or restores the frame after a new source.
    // Frame zero is already current, and seeking to it would hide the poster.
    if (first && clock.get() > 0n) clock.seek(clock.get());
  }

  const listeners = {
    loadedmetadata: measure,
    durationchange: measure,
    emptied() {
      last = null;
      seeking = false;
      onReady(null);
    },
    seeked() {
      // A newer seek may have replaced the one that raised this event.
      if (!video.seeking) seeking = false;
    },
    play() {
      if (presentsFrames) return;
      cancelAnimationFrame(callback);
      callback = requestAnimationFrame(followTime);
    },
    pause() {
      if (last === null || seeking || video.ended || !video.paused) return;
      // Firefox can leave a frame on screen that it never reports, one after the clock's, and
      // currentTime can name a neighbour of the picture in any browser. Neither tells which frame
      // is shown, so send the picture to the last known one. In Chrome that is already the picture.
      clock.seek(presentsFrames ? clock.get() : BigInt(Math.round(video.currentTime * US)));
    },
    ended() {
      if (last !== null) show(frameUs(last, rate));
    },
  };
  for (const [type, listener] of Object.entries(listeners)) video.addEventListener(type, listener);

  const removeResolver = clock.resolveWith((us) =>
    snapToFrame(clampUs(us, last === null ? us : frameUs(last, rate)), rate),
  );
  const unsubscribe = clock.onSeek((us) => {
    if (last === null) return;
    seeking = true;
    video.currentTime = frameCentreSeconds(frameAt(us, rate), rate);
  });
  if (presentsFrames) followFrames();
  measure();

  return {
    step(frames) {
      if (last === null) return;
      video.pause();
      clock.seek(stepFrameIndex(clock.get(), BigInt(frames), rate, frameUs(last, rate)));
    },
    toggle() {
      if (last === null) return;
      if (!video.paused) {
        video.pause();
        return;
      }
      if (frameAt(clock.get(), rate) >= last) clock.seek(0n);
      // A refusal leaves the video paused, which the play button already shows.
      void video.play().catch(() => {});
    },
    dispose() {
      for (const [type, listener] of Object.entries(listeners))
        video.removeEventListener(type, listener);
      removeResolver();
      unsubscribe();
      if (presentsFrames) video.cancelVideoFrameCallback(callback);
      else cancelAnimationFrame(callback);
    },
  };
}
