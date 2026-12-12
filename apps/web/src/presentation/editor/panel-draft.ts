"use client";

import { createContext, useContext, useEffect, useId } from "react";

export const PanelDraftContext = createContext<((id: string, dirty: boolean) => void) | null>(null);

export function usePanelDraft(dirty: boolean) {
  const id = useId();
  const update = useContext(PanelDraftContext);
  useEffect(() => {
    if (!update || !dirty) return;
    update(id, true);
    return () => update(id, false);
  }, [dirty, id, update]);
}
