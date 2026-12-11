"use client";

import { usePreferences } from "../i18n";

export function useArabicMedia() {
  return usePreferences().language === "ar";
}
