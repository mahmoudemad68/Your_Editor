/** A transition plugin on the join of two clips (US-403). The timeline keeps its place, its duration,
 * the component that draws it and what the sound does. Pure data. */
import { DomainError } from "../../kernel/error.js";
import type { Microseconds } from "../../kernel/time.js";
import { object } from "./validation.js";
import { restoreComponentReference, type ComponentReferenceV1 } from "./component-instance.js";

/** `crossfade` blends the sound of the two clips. `dip` fades it out to the cut and in again. */
export const TRANSITION_SOUNDS = Object.freeze(["crossfade", "dip"] as const);
export type TransitionSound = (typeof TRANSITION_SOUNDS)[number];
/** Each one is a component that the renderer has to check and draw. */
export const MAX_TIMELINE_TRANSITIONS = 128;

/** Half in each clip. An odd microsecond goes to the second one. */
export function transitionWindow(
  joinUs: Microseconds,
  durationUs: Microseconds,
): { readonly startUs: Microseconds; readonly endUs: Microseconds } {
  const startUs = joinUs - durationUs / 2n;
  return { startUs, endUs: startUs + durationUs };
}
/** Half of the shorter clip. A transition then covers at most a quarter of each clip, so it never
 * leaves the two clips and never meets the transition at the other end of one of them. */
export function maximumTransitionUs(fromUs: Microseconds, toUs: Microseconds): Microseconds {
  return (fromUs < toUs ? fromUs : toUs) / 2n;
}
export function transitionSound(value: unknown): TransitionSound {
  if (!TRANSITION_SOUNDS.includes(value as TransitionSound))
    throw new DomainError("Unsupported transition sound.");
  return value as TransitionSound;
}
/** The component of a transition. The component registry checks its props, not the timeline. */
export function restoreTransitionComponent(value: unknown): ComponentReferenceV1 {
  return restoreComponentReference(object(value, ["name", "version", "props"]));
}
