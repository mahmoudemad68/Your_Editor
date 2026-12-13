export const LOCALE_COOKIE = "editagent_locale";
export const LANGUAGES = ["en", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "ar";
}

export function localeCookieEntries(header: string): string[] {
  return header.split(";").filter((entry) => entry.split("=", 1)[0]?.trim() === LOCALE_COOKIE);
}

export function readLocaleCookie(header: string): Language | undefined {
  // RequestCookies collapses duplicate names and decodes their values. Check the wire value
  // directly so duplicate, escaped and malformed choices are rejected.
  const entries = localeCookieEntries(header);
  if (entries.length !== 1) return undefined;
  const entry = entries[0]?.trimStart();
  const prefix = `${LOCALE_COOKIE}=`;
  if (!entry?.startsWith(prefix)) return undefined;
  const value = entry.slice(prefix.length);
  return isLanguage(value) ? value : undefined;
}

export function languageFromCookie(header: string): Language {
  return readLocaleCookie(header) ?? "en";
}
