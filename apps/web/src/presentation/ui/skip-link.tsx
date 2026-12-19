"use client";

import { useMessages } from "../i18n";

export function SkipLink() {
  const t = useMessages();
  return (
    <a
      href="#main-content"
      className="sr-only z-[60] rounded-6 bg-surface-raised px-ui-12 py-ui-8 text-text-primary shadow-ui-md focus:not-sr-only focus:fixed focus:start-ui-8 focus:top-ui-8"
    >
      {t.shell.skip}
    </a>
  );
}
