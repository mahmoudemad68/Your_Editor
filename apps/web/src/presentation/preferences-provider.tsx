"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { preferenceStore, PreferenceStore, type Language, type Preferences } from "./preferences";

const PreferenceContext = createContext(preferenceStore);

export function PreferencesProvider({
  children,
  language,
}: {
  children: ReactNode;
  language: Language;
}) {
  const [store] = useState(() => new PreferenceStore(language));
  useEffect(() => {
    store.initialize();
    const navigateHistory = (event: PopStateEvent) => {
      if (!store.needsDocumentNavigation()) return;
      // Handle same-document history entries before Next restores their old locale tree.
      event.stopImmediatePropagation();
      window.location.reload();
    };
    window.addEventListener("popstate", navigateHistory, true);
    return () => window.removeEventListener("popstate", navigateHistory, true);
  }, [store]);
  return <PreferenceContext.Provider value={store}>{children}</PreferenceContext.Provider>;
}

export function usePreferenceStore(): PreferenceStore {
  return useContext(PreferenceContext);
}

export function usePreferences(): Preferences {
  const store = usePreferenceStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}
