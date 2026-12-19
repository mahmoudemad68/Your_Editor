"use client";

import { useParams } from "next/navigation";
import { useEffect } from "react";
import { isLanguage, languageFromCookie } from "../../contracts/locale";
import { directionFor } from "../preferences";

/** Next can recover from a render error with a new document element. */
export function RestoreDocumentLanguage() {
  const params = useParams<{ locale?: string }>();
  const locale = params?.locale;
  useEffect(() => {
    const root = document.documentElement;
    if (root.lang && root.dir) return;
    const language = isLanguage(locale) ? locale : languageFromCookie(document.cookie);
    root.lang ||= language;
    root.dir ||= directionFor(language);
  }, [locale]);
  return null;
}
