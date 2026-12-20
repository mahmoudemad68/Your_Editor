import type {
  CapabilityMessageParameters,
  UnavailableReason,
} from "../../contracts/capability-outcome";
import { localizeWorkspaceMessage } from "../i18n";
import { localizeProxyError } from "../proxy-error-copy";
import { mediaCopyFor } from "../media/copy";
import type { Language } from "../preferences";
import { editorArabicCopy, editorCopyFor, formatCopy, type EditorCopyKey } from "./copy";

export const capabilityEnglish = {
  PLANNER_NOT_CONFIGURED:
    "AI editing from a prompt is not available yet. The planner is not configured for this workspace.",
  NO_WEB_ROUTE: "This action is not available in the web app yet.",
  NO_BACKEND_API: "This feature is not available yet.",
  DEMO_ONLY: "This feature is planned. It is shown only in the demo workspace.",
  NO_PREPARED_RESULT: "This action is not available.",
} satisfies Record<UnavailableReason, string>;

export const capabilityArabic = {
  PLANNER_NOT_CONFIGURED:
    "لا يتوفر التحرير بالذكاء الاصطناعي من خلال طلب نصّي بعد. لم يُضبط مخطّط التحرير لمساحة العمل هذه.",
  NO_WEB_ROUTE: "هذا الإجراء غير متاح في تطبيق الويب بعد.",
  NO_BACKEND_API: "هذه الميزة غير متاحة بعد.",
  DEMO_ONLY: "هذه الميزة مخطّط لها. تظهر في مساحة العمل التجريبية فقط.",
  NO_PREPARED_RESULT: "هذا الإجراء غير متاح.",
} satisfies Record<UnavailableReason, string>;

export function localizeCapabilityMessage(
  message: string,
  language: Language,
  fallback?: string,
  parameters?: CapabilityMessageParameters,
): string {
  const copy = language === "ar" ? capabilityArabic : capabilityEnglish;
  const template = Object.hasOwn(copy, message)
    ? copy[message as UnavailableReason]
    : message === "ANALYSIS_NOT_AVAILABLE"
      ? mediaCopyFor(language)("Analysis is not available.")
      : (localizeProxyError(message, language) ??
        localizeWorkspaceMessage(message, language, fallback));
  return formatCopy(template, parameters);
}

/** Resolve a port result or a checked editor message before it reaches an alert. */
export function localizeEditorError(
  message: string,
  language: Language,
  parameters?: CapabilityMessageParameters,
  unknownMessage = editorCopyFor(language)(
    "The editing request could not be completed. Try again.",
  ),
): string {
  const copy = editorCopyFor(language);
  const fallback = Object.hasOwn(editorArabicCopy, message)
    ? copy(message as EditorCopyKey, parameters)
    : unknownMessage;
  return localizeCapabilityMessage(message, language, fallback, parameters);
}
