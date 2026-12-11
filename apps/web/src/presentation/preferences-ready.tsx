"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  PREFERENCES_PENDING_ATTRIBUTE,
  preferenceStore,
  type PreferenceStore,
} from "./preferences";

/**
 * Reveals a page the boot script hid for a stored Arabic preference (QA-UIB4-3). Hydration first
 * renders the English server snapshot; the store then re-renders every subscriber with the stored
 * language. Only once this component has rendered that same language, in the same commit as all
 * other strings, are `lang`/`dir` applied and the page shown. English visitors are never hidden.
 */
export function PreferencesReady({ store = preferenceStore }: { store?: PreferenceStore }) {
  const rendered = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  useEffect(() => {
    if (rendered.language !== store.getSnapshot().language) return;
    store.apply();
    document.documentElement.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
  }, [rendered, store]);
  return null;
}
