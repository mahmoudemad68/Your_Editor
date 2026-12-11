"use client";

import { RouteError } from "../presentation/global/route-error";
import { useMessages, usePreferences } from "../presentation/i18n";
import { resolveTheme } from "../presentation/preferences";
import "./globals.css";

export default function GlobalError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const { language, dir } = useMessages();
  const { theme } = usePreferences();
  return (
    <html
      lang={language}
      dir={dir}
      data-theme={resolveTheme(theme, false)}
      suppressHydrationWarning
    >
      <body>
        <RouteError retry={retry} />
      </body>
    </html>
  );
}
