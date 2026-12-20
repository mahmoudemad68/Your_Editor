"use client";

import { usePreferences } from "../i18n";
import { mediaCopyFor } from "./copy";

export function useArabicMedia() {
  return usePreferences().language === "ar";
}

export function demoAddSampleVideoLabel(arabic: boolean) {
  return mediaCopyFor(arabic ? "ar" : "en")("Add sample video");
}

export function demoRemovedSampleMessage(arabic: boolean) {
  return mediaCopyFor(arabic ? "ar" : "en")("Sample source removed.");
}
