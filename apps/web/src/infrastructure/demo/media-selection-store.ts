import { DEMO_MEDIA_SELECTION_STATE } from "../../contracts/workspace-mode";

export interface MediaSelection {
  added: boolean;
  removed: string[];
}

export const EMPTY_MEDIA_SELECTION: MediaSelection = { added: false, removed: [] };

function isSelection(value: unknown): value is MediaSelection {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<MediaSelection>;
  return (
    typeof record.added === "boolean" &&
    Array.isArray(record.removed) &&
    record.removed.every((id: unknown) => typeof id === "string")
  );
}

export const mediaSelectionState = {
  store: "selections",
  name: DEMO_MEDIA_SELECTION_STATE,
  fallback: EMPTY_MEDIA_SELECTION,
  accepts: isSelection,
} as const;
