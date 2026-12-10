"use client";

import { useSyncExternalStore } from "react";

function subscribe(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributeFilter: ["lang"] });
  return () => observer.disconnect();
}

export function useArabicMedia() {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.lang.startsWith("ar"),
    () => false,
  );
}
