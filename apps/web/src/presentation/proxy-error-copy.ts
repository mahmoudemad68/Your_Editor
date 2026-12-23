import type { Language } from "../contracts/locale";
import { projectErrorMessage, type ProxyError } from "../contracts/proxy-errors";
import { editorArabicCopy } from "./editor/copy";
import { mediaArabicCopy, mediaCopyFor } from "./media/copy";

export const proxyErrorCopy = {
  EDITOR_CONFLICT: [
    "The timeline changed or this operation is not available. Reload the timeline.",
    "تغيّر الخط الزمني أو أن هذا الإجراء غير متاح. أعد تحميل الخط الزمني.",
  ],
  EDITOR_ACCESS: [
    "This project or export is not available to you.",
    "هذا المشروع أو التصدير غير متاح لك.",
  ],
  EDITOR_INVALID_EDIT: [
    "The edit is outside the selected clip or has invalid parameters.",
    "يقع التعديل خارج المقطع المحدد أو يتضمن قيمًا غير صالحة.",
  ],
  EDITOR_RENDER_UNAVAILABLE: [
    "Rendering is not configured or a required service is unavailable.",
    "لم تُضبط خدمة التصيير أو أن إحدى الخدمات المطلوبة غير متاحة.",
  ],
  EDITOR_INVALID_PROJECT: ["Invalid project identity.", "معرّف المشروع غير صالح."],
  EDITOR_INVALID_OPERATION: ["Invalid editing operation.", "عملية التحرير غير صالحة."],
  EDITOR_EXPECTS_JSON: ["Send JSON editing parameters.", "أرسل معلمات التحرير بتنسيق JSON."],
  ANALYSIS_INVALID_MEDIA: ["Invalid media identity.", "معرّف الوسائط غير صالح."],
  ANALYSIS_NOT_READY: [
    "Analysis is not available yet. Refresh after processing finishes.",
    "التحليل غير متاح بعد. حدّث الصفحة بعد انتهاء المعالجة.",
  ],
  ANALYSIS_ACCESS: [
    "You do not have access to this analysis.",
    "ليس لديك صلاحية الوصول إلى هذا التحليل.",
  ],
  ANALYSIS_UNVERIFIED: [
    "Analysis response could not be verified.",
    "تعذّر التحقق من نتيجة التحليل.",
  ],
  UPLOAD_INVALID_ROUTE: ["The upload route is not valid.", "مسار الرفع غير صالح."],
  UPLOAD_METADATA_TOO_LARGE: [
    "The upload metadata is too large.",
    "حجم البيانات الوصفية للرفع أكبر من الحد المسموح.",
  ],
  UPLOAD_INVALID_METADATA: [
    "The upload metadata is not valid.",
    "البيانات الوصفية للرفع غير صالحة.",
  ],
  UPLOAD_INVALID_DECLARATION: [
    "The upload declaration is not valid.",
    "بيانات طلب الرفع غير صالحة.",
  ],
  UPLOAD_REQUEST_FAILED: ["The upload request was not completed.", "لم يكتمل طلب الرفع."],
  EDITOR_REQUEST_FAILED: [
    "The editing request could not be completed. Try again.",
    editorArabicCopy["The editing request could not be completed. Try again."],
  ],
  ANALYSIS_REQUEST_FAILED: [
    "Analysis could not be loaded. Try again.",
    mediaArabicCopy["Analysis could not be loaded. Try again."],
  ],
  UPLOAD_SERVICE_UNAVAILABLE: [
    "The upload service is unavailable.",
    mediaArabicCopy["The upload service is unavailable."],
  ],
  AGENT_RUN_INVALID: ["This run request is not valid.", "طلب التشغيل هذا غير صالح."],
  AGENT_RUN_ACCESS: ["This run is not available to you.", "هذا التشغيل غير متاح لك."],
  AGENT_RUN_ROLE: [
    "Only an Owner or Editor can start or stop a run.",
    "يمكن للمالك أو المحرر فقط بدء التشغيل أو إيقافه.",
  ],
  AGENT_RUN_CONFLICT: [
    "The run could not start. The timeline changed, or too many runs are active in this project.",
    "تعذّر بدء التشغيل. تغيّر الخط الزمني، أو توجد تشغيلات نشطة كثيرة في هذا المشروع.",
  ],
  AGENT_RUN_REQUEST_FAILED: [
    "The run service did not complete the request. Try again.",
    "لم تُكمل خدمة التشغيل الطلب. حاول مجددًا.",
  ],
} satisfies Record<ProxyError, readonly [string, string]>;

export function localizeProxyError(message: string, language: Language): string | undefined {
  if (Object.hasOwn(proxyErrorCopy, message))
    return proxyErrorCopy[message as ProxyError][language === "ar" ? 1 : 0];
  return undefined;
}

export function localizeAnalysisError(message: string, language: Language): string {
  return (
    localizeProxyError(message, language) ??
    proxyErrorCopy.ANALYSIS_REQUEST_FAILED[language === "ar" ? 1 : 0]
  );
}

export function localizeMediaError(message: string, language: Language, fallback: string): string {
  const copy = projectErrorMessage(message) ?? message;
  return (
    localizeProxyError(message, language) ??
    (Object.hasOwn(mediaArabicCopy, copy) ? mediaCopyFor(language)(copy) : fallback)
  );
}
