import { isLanguage, type Language } from "../contracts/locale";

const en = {
  welcome: "Welcome to EditAgent",
  recovery: "Account recovery — EditAgent",
  demo: "EditAgent demo",
  designSystem: "Design system reference · EditAgent",
  components: "Motion graphics · EditAgent",
  description: "Project dashboard for EditAgent",
};

const ar: typeof en = {
  welcome: "مرحبًا بك في EditAgent",
  recovery: "استرداد الحساب — EditAgent",
  demo: "عرض EditAgent التجريبي",
  designSystem: "مرجع نظام التصميم · EditAgent",
  components: "الرسوم المتحركة · EditAgent",
  description: "لوحة مشاريع EditAgent",
};

export const routeMetadataCopy = { en, ar } satisfies Record<Language, typeof en>;

// The public proxy selects this segment from the locale cookie before routing.
export function metadataCopyFor(locale: string) {
  return routeMetadataCopy[isLanguage(locale) ? locale : "en"];
}
