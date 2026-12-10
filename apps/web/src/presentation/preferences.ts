/**
 * Appearance and language preferences kept on this device only. There is no account API for
 * preferences yet, so nothing here is sent to a server. Values are validated on every read: an
 * unknown stored value falls back to the product default (dark, English).
 */

export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";
export type Language = "en" | "ar";
export type Direction = "ltr" | "rtl";

export interface Preferences {
  readonly theme: ThemePreference;
  readonly language: Language;
}

export const THEME_STORAGE_KEY = "editagent:theme";
export const LANGUAGE_STORAGE_KEY = "editagent:language";
export const DEFAULT_PREFERENCES: Preferences = Object.freeze({ theme: "dark", language: "en" });

const LIGHT_QUERY = "(prefers-color-scheme: light)";

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "dark" || value === "light" || value === "system";
}

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "ar";
}

export function directionFor(language: Language): Direction {
  return language === "ar" ? "rtl" : "ltr";
}

export function resolveTheme(theme: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (theme === "system") return systemPrefersLight ? "light" : "dark";
  return theme;
}

export function readPreferences(storage: PreferenceStorage | null): Preferences {
  if (storage === null) return DEFAULT_PREFERENCES;
  try {
    const theme = storage.getItem(THEME_STORAGE_KEY);
    const language = storage.getItem(LANGUAGE_STORAGE_KEY);
    return {
      theme: isThemePreference(theme) ? theme : DEFAULT_PREFERENCES.theme,
      language: isLanguage(language) ? language : DEFAULT_PREFERENCES.language,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

/** Writes the resolved theme, language and direction on the document root. */
export function applyPreferences(
  root: HTMLElement,
  preferences: Preferences,
  systemPrefersLight: boolean,
): void {
  root.dataset.theme = resolveTheme(preferences.theme, systemPrefersLight);
  root.lang = preferences.language;
  root.dir = directionFor(preferences.language);
}

/**
 * Runs before first paint (inline in the root layout) so a stored theme or Arabic direction does
 * not flash the defaults. It mirrors `readPreferences` + `applyPreferences` and does nothing else.
 */
export const PREFERENCES_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,s=window.localStorage,t=s.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)}),l=s.getItem(${JSON.stringify(
  LANGUAGE_STORAGE_KEY,
)});if(t==="system")t=window.matchMedia&&window.matchMedia(${JSON.stringify(
  LIGHT_QUERY,
)}).matches?"light":"dark";if(t==="light"||t==="dark")d.setAttribute("data-theme",t);if(l==="ar"){d.setAttribute("lang","ar");d.setAttribute("dir","rtl")}}catch(e){}})();`;

function browserStorage(): PreferenceStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function systemPrefersLight(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(LIGHT_QUERY).matches
    : false;
}

/**
 * External store for `useSyncExternalStore`. The server snapshot is always the default, so the
 * first client render matches the server HTML; the stored value is applied right after.
 */
export class PreferenceStore {
  private snapshot: Preferences | null = null;
  private listeners = new Set<() => void>();
  private detach: (() => void) | null = null;

  constructor(
    private readonly storage: () => PreferenceStorage | null = browserStorage,
    private readonly prefersLight: () => boolean = systemPrefersLight,
  ) {}

  getSnapshot = (): Preferences => {
    this.snapshot ??= readPreferences(this.storage());
    return this.snapshot;
  };

  getServerSnapshot = (): Preferences => DEFAULT_PREFERENCES;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.attach();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detach?.();
        this.detach = null;
      }
    };
  };

  setTheme(theme: ThemePreference): void {
    this.update({ ...this.getSnapshot(), theme }, THEME_STORAGE_KEY, theme);
  }

  setLanguage(language: Language): void {
    this.update({ ...this.getSnapshot(), language }, LANGUAGE_STORAGE_KEY, language);
  }

  /** Re-applies the current preferences to the document (e.g. after the system theme changes). */
  apply(): void {
    if (typeof document === "undefined") return;
    applyPreferences(document.documentElement, this.getSnapshot(), this.prefersLight());
  }

  private update(next: Preferences, key: string, value: string): void {
    try {
      this.storage()?.setItem(key, value);
    } catch {
      // Storage can be blocked; the choice still applies for this visit.
    }
    this.snapshot = next;
    this.apply();
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private attach(): void {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== LANGUAGE_STORAGE_KEY) return;
      this.snapshot = readPreferences(this.storage());
      this.apply();
      this.emit();
    };
    window.addEventListener("storage", onStorage);
    const media = typeof window.matchMedia === "function" ? window.matchMedia(LIGHT_QUERY) : null;
    const onScheme = () => {
      if (this.getSnapshot().theme === "system") this.apply();
    };
    media?.addEventListener?.("change", onScheme);
    this.detach = () => {
      window.removeEventListener("storage", onStorage);
      media?.removeEventListener?.("change", onScheme);
    };
  }
}

export const preferenceStore = new PreferenceStore();
