"use client";

import { usePreferences } from "../i18n";

export function useArabicMedia() {
  return usePreferences().language === "ar";
}

export function demoAddSampleVideoLabel(arabic: boolean) {
  return arabic ? "إضافة فيديو تجريبي" : "Add sample video";
}

export function demoRemovedSampleMessage(arabic: boolean) {
  return arabic ? "تمت إزالة المصدر التجريبي." : "Sample source removed.";
}
