import type { AgentRunBrief } from "../contracts/agent-port";
import { isUuidV7 } from "../contracts/identifiers";
import type { TargetPlatform } from "../contracts/project-settings-port";

export const PROMPT_LIMIT = 2000;
export const PLATFORM_ASPECT = {
  reels: "9:16",
  tiktok: "9:16",
  shorts: "9:16",
  landscape: "16:9",
} as const satisfies Record<TargetPlatform, AgentRunBrief["aspectRatio"]>;
export const PLATFORMS = Object.keys(PLATFORM_ASPECT) as TargetPlatform[];
export const ASPECT_RATIOS = [
  "9:16",
  "1:1",
  "16:9",
] as const satisfies readonly AgentRunBrief["aspectRatio"][];
export const DURATIONS = [15, 30, 45, 60, 90] as const;
/** Steps before the project exists: name, format, prompt, review. */
export const LAST_SETUP_STEP = 3;

export interface NewProjectDraft {
  readonly step: number;
  readonly name: string;
  readonly prompt: string;
  readonly brief: AgentRunBrief;
  /** Set once the project was created; the wizard then continues with its footage. */
  readonly projectId: string | null;
}

export const EMPTY_DRAFT: NewProjectDraft = {
  step: 0,
  name: "",
  prompt: "",
  brief: { platform: "reels", aspectRatio: "9:16", durationSeconds: 30 },
  projectId: null,
};

/** One draft per account, so a shared browser never shows another person's prompt. */
export const draftKey = (userId: string) => `editagent.new-project-draft:${userId}`;

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Browser policy can block storage so that reading the property itself throws. */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Reads a draft, or null when there is none or it does not have the expected shape. */
export function readDraft(storage: DraftStorage | null, userId: string): NewProjectDraft | null {
  if (!storage) return null;
  try {
    const value = JSON.parse(storage.getItem(draftKey(userId)) ?? "null") as Partial<
      Record<keyof NewProjectDraft, unknown>
    > | null;
    if (typeof value !== "object" || value === null) return null;
    const { step, name, prompt, projectId } = value;
    const brief = value.brief as Partial<Record<keyof AgentRunBrief, unknown>> | null | undefined;
    const platform = PLATFORMS.find((item) => item === brief?.platform);
    const aspectRatio = ASPECT_RATIOS.find((item) => item === brief?.aspectRatio);
    const durationSeconds = DURATIONS.find((item) => item === brief?.durationSeconds);
    if (
      !Number.isInteger(step) ||
      typeof name !== "string" ||
      typeof prompt !== "string" ||
      !platform ||
      !aspectRatio ||
      !durationSeconds ||
      (projectId !== null && !isUuidV7(projectId))
    )
      return null;
    return {
      step: Math.min(Math.max(step as number, 0), LAST_SETUP_STEP),
      name,
      prompt,
      brief: { platform, aspectRatio, durationSeconds },
      projectId,
    };
  } catch {
    return null;
  }
}

/** Best effort: the wizard keeps working when storage is full or blocked. */
export function writeDraft(
  storage: DraftStorage | null,
  userId: string,
  draft: NewProjectDraft | null,
): void {
  if (!storage) return;
  try {
    if (draft === null || JSON.stringify(draft) === JSON.stringify(EMPTY_DRAFT))
      storage.removeItem(draftKey(userId));
    else storage.setItem(draftKey(userId), JSON.stringify(draft));
  } catch {
    // Nothing to recover: the draft lives on in memory.
  }
}
