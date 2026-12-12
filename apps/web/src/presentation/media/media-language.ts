"use client";

import { usePreferences } from "../i18n";

export function useArabicMedia() {
  return usePreferences().language === "ar";
}

export function demoAddSampleVideoLabel(arabic: boolean) {
  return arabic ? "إضافة فيديو تجريبي" : "Add sample video";
}
