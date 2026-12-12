export const LOCALE_COOKIE = "editagent_locale";
export const LANGUAGES = ["en", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "ar";
}

export function localeCookieEntries(header: string): string[] {
  return header.split(";").filter((entry) => entry.split("=", 1)[0]?.trim() === LOCALE_COOKIE);
}

export function languageFromCookie(header: string): Language {
  // RequestCookies collapses duplicate names and decodes their values. Check the wire value
  // directly so duplicate, escaped and malformed choices all take the default.
  const values = localeCookieEntries(header);
  return values.length === 1 && values[0]?.trimStart() === `${LOCALE_COOKIE}=ar` ? "ar" : "en";
}
