"use client";

import { useSyncExternalStore } from "react";
import { isLanguage, readLocaleCookie, type Language } from "../../contracts/locale";
import { directionFor, resolveTheme } from "../preferences";
import { usePreferences } from "../preferences-provider";
import { globalCopy } from "./copy";
import { RouteError } from "./route-error";

const subscribe = () => () => {};
const serverLanguage = () => "en" as const;

function browserLanguage(): Language {
  const { cookie, documentElement } = document;
  return (
    readLocaleCookie(cookie) ?? (isLanguage(documentElement.lang) ? documentElement.lang : "en")
  );
}

export function GlobalErrorDocument({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  // A client replacement reads the locale on its first render. Hydrating server error
  // markup starts with the server snapshot and then reconciles to the browser locale.
  const language = useSyncExternalStore(subscribe, browserLanguage, serverLanguage);
  const { theme } = usePreferences();
  return (
    <html lang={language} dir={directionFor(language)} data-theme={resolveTheme(theme, false)}>
      <head>
        <title>{globalCopy[language].error}</title>
      </head>
      <body>
        <RouteError language={language} retry={retry} />
      </body>
    </html>
  );
}
