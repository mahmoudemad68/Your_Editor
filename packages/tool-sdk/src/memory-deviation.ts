/** US-409: where a tool call leaves the remembered style of its project. The comparison only warns.
 * It never blocks, changes or repairs a call: the agent decides what to do with the warning. */
import {
  captionLook,
  memoryValues,
  type CaptionLook,
  type CreativeMemoryChange,
  type CreativeMemoryV1,
  type FontRole,
  type ReframeAspect,
} from "@editagent/domain";

/** How far a value may be from the remembered one without a warning. Every other field has to be
 * equal. docs/contracts/creative-memory.md explains the numbers. */
export const MEMORY_TOLERANCE = Object.freeze({ zoomIntensity: 0.05, musicGainDb: 1 });
export interface MemoryDeviation {
  readonly code: "memory_deviation";
  /** The path of the remembered value, such as `captionStyle.color`. */
  readonly field: string;
  readonly remembered: string | number;
  readonly proposed: string | number;
  readonly tolerance: number;
}

const music = (input: unknown): CreativeMemoryChange => ({
  musicGainDb: (input as { musicGainDb: number }).musicGainDb,
});
const caption = (input: unknown): CreativeMemoryChange => ({
  captionStyle: captionLook((input as { style: CaptionLook }).style),
});
/** The style that a schema-valid input states. A tool that is not here states none: no tool takes an
 * editing style, a pacing or a palette yet. */
const STATED: ReadonlyMap<string, (input: unknown) => CreativeMemoryChange> = new Map([
  ["editing.add-caption", caption],
  ["editing.update-caption-style", caption],
  ["editing.add-music", music],
  ["editing.select-music", music],
  ["editing.mix-audio", music],
  ["editing.add-zoom", (input) => ({ zoomIntensity: (input as { intensity: number }).intensity })],
  [
    "editing.reframe-video",
    (input) => ({ aspectRatio: (input as { aspectRatio: ReframeAspect }).aspectRatio }),
  ],
  [
    "editing.add-transition",
    (input) => {
      const { name } = input as { name: string };
      // The memory calls a crossfade a dissolve. It has no name for the other transitions, and each
      // of them is another style than both that it knows.
      return { transitionStyle: (name === "crossfade" ? "dissolve" : name) as "dissolve" };
    },
  ],
  [
    "editing.set-font-role",
    (input) => {
      const { role, fontId } = input as { role: FontRole; fontId: string };
      return { fonts: { [role]: fontId } };
    },
  ],
]);
export const hasRememberedStyle = (toolName: string): boolean => STATED.has(toolName);

export function memoryDeviations(
  memory: CreativeMemoryV1,
  toolName: string,
  input: unknown,
): readonly MemoryDeviation[] {
  const stated = STATED.get(toolName)?.(input);
  if (!stated) return [];
  const remembered = memoryValues(memory);
  return [...memoryValues(stated)].flatMap(([field, proposed]) => {
    const before = remembered.get(field),
      tolerance = Object.hasOwn(MEMORY_TOLERANCE, field)
        ? MEMORY_TOLERANCE[field as keyof typeof MEMORY_TOLERANCE]
        : 0;
    if (before === undefined || before === proposed) return [];
    // The margin is for binary fractions: 1.25 - 1.2 is a little more than 0.05.
    if (
      typeof before === "number" &&
      typeof proposed === "number" &&
      Math.abs(before - proposed) <= tolerance + 1e-9
    )
      return [];
    return [{ code: "memory_deviation" as const, field, remembered: before, proposed, tolerance }];
  });
}
