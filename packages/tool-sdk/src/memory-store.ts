/** US-409: how the memory of a project is read and written. The executor reads it, and the memory tool
 * and the project settings write it. */
import {
  changeCreativeMemory,
  memoryConflicts,
  type CreativeMemoryChange,
  type CreativeMemoryV1,
  type MemoryOrigin,
} from "@editagent/domain";
import { ToolError, canonicalJson } from "./validation.js";

export interface StoredCreativeMemory {
  readonly revision: number;
  /** The timeline state that the decision was made for. Null for a decision without a timeline. */
  readonly timelineSha256: string | null;
  readonly memory: CreativeMemoryV1;
}
export interface CreativeMemoryReader {
  read(projectId: string): Promise<StoredCreativeMemory | null>;
}
export interface CreativeMemoryWrite {
  readonly projectId: string;
  readonly actorId: string;
  readonly timelineId: string | null;
  /** Null for a person's change of the settings, which is no tool execution. */
  readonly executionId: string | null;
  readonly origin: MemoryOrigin;
  readonly change: CreativeMemoryChange;
}
/** One atomic step for each write: it checks that the actor may edit the project now and that the
 * timeline and the fonts belong to it, refuses an `agent_decision` that would replace a remembered
 * value with `memory_conflict`, and adds a revision only if a value changes. */
export interface CreativeMemoryStore extends CreativeMemoryReader {
  record(
    write: CreativeMemoryWrite,
    signal?: AbortSignal,
  ): Promise<StoredCreativeMemory & { readonly changed: boolean }>;
}

/** The memory after a write, or null when it changes nothing. Every store decides with this. */
export function decideMemoryWrite(
  before: CreativeMemoryV1,
  { origin, change }: Pick<CreativeMemoryWrite, "origin" | "change">,
): CreativeMemoryV1 | null {
  if (origin === "agent_decision" && memoryConflicts(before, change).length)
    throw new ToolError("memory_conflict");
  const next = changeCreativeMemory(before, change);
  return canonicalJson(next) === canonicalJson(before) ? null : next;
}
