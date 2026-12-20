"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/** Remember focus just before reconciling a view that can remove the focused control. */
export function useFocusRecovery(fallback: RefObject<HTMLElement | null>) {
  const previous = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const focused = previous.current;
    previous.current = null;
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      fallback.current?.focus();
    }
  });
  return useCallback(() => {
    previous.current = document.activeElement;
  }, []);
}
