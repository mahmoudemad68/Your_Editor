import type { ComponentFrame } from "./factory.js";

/** The usual lengths of a transition. The timeline also limits it to half of the shorter clip. */
export const TRANSITION_DURATION = {
  minimumUs: "200000",
  maximumUs: "2000000",
  defaultUs: "500000",
} as const;

/** How far a transition is in this frame, between 0 and 1 and never one of them: before its first
 * frame only the old clip is on the screen, and after its last frame only the new one. */
export const transitionProgress = ({
  frame,
  durationInFrames,
}: Pick<ComponentFrame, "frame" | "durationInFrames">): number => (frame + 0.5) / durationInFrames;

/** The same way with a slow start and a slow end. */
export const smooth = (progress: number): number => progress * progress * (3 - 2 * progress);
