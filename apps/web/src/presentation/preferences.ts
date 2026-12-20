import { isLanguage, LOCALE_COOKIE, localeCookieEntries, type Language } from "../contracts/locale";

export type { Language };
export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";
export type Direction = "ltr" | "rtl";

export interface Preferences {
  readonly theme: ThemePreference;
  readonly language: Language;
}

export const THEME_STORAGE_KEY = "editagent:theme";
export const LANGUAGE_STORAGE_KEY = "editagent:language";
export const DEFAULT_PREFERENCES: Preferences = Object.freeze({ theme: "dark", language: "en" });

const LIGHT_QUERY = "(prefers-color-scheme: light)";
const LOCALE_MAX_AGE = 365 * 24 * 60 * 60;

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "dark" || value === "light" || value === "system";
}

export function directionFor(language: Language): Direction {
  return language === "ar" ? "rtl" : "ltr";
}

export function resolveTheme(theme: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (theme === "system") return systemPrefersLight ? "light" : "dark";
  return theme;
}

function readTheme(storage: PreferenceStorage | null): ThemePreference {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(value)) return value;
  } catch {
    // A blocked storage area behaves like an empty one.
  }
  return DEFAULT_PREFERENCES.theme;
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

/** The theme is device-local and is applied before the first paint. */
export const PREFERENCES_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,s=window.localStorage,t=s.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});if(t==="system")t=window.matchMedia&&window.matchMedia(${JSON.stringify(
  LIGHT_QUERY,
)}).matches?"light":"dark";if(t==="light"||t==="dark")d.setAttribute("data-theme",t)}catch(e){}})();`;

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

function persistLanguage(language: Language) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${language}; Path=/; SameSite=Lax; Max-Age=${LOCALE_MAX_AGE}${secure}`;
}

/** Each locale root owns a store whose first client snapshot matches its server snapshot. */
export class PreferenceStore {
  private readonly initial: Preferences;
  private snapshot: Preferences;
  private listeners = new Set<() => void>();
  private detach: (() => void) | null = null;
  private migrated = false;
  private localeChanged = false;

  constructor(
    language: Language = "en",
    private readonly storage: () => PreferenceStorage | null = browserStorage,
    private readonly prefersLight: () => boolean = systemPrefersLight,
  ) {
    this.initial = { ...DEFAULT_PREFERENCES, language };
    this.snapshot = this.initial;
  }

  getSnapshot = (): Preferences => this.snapshot;
  getServerSnapshot = (): Preferences => this.initial;
  needsDocumentNavigation = (): boolean => this.localeChanged;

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

  initialize(): void {
    if (typeof document === "undefined") return;
    const theme = readTheme(this.storage());
    if (theme !== this.snapshot.theme) this.update({ ...this.snapshot, theme });
    this.migrateLanguage();
  }

  setTheme(theme: ThemePreference): void {
    try {
      this.storage()?.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // A device can block persistence while allowing the current visit to use the choice.
    }
    this.update({ ...this.snapshot, theme });
  }

  setLanguage(language: Language): void {
    if (typeof document === "undefined") return;
    const changed = this.snapshot.language !== language;
    if (changed) {
      this.snapshot = { ...this.snapshot, language };
      this.apply();
    }
    persistLanguage(language);
    if (changed) {
      this.localeChanged = true;
      this.emit();
    }
  }

  private migrateLanguage(): void {
    if (this.migrated) return;
    this.migrated = true;
    try {
      const storage = this.storage();
      const legacy = storage?.getItem(LANGUAGE_STORAGE_KEY);
      if (legacy == null) return;
      // Keep the initial server render intact on a legacy-only visit. Subsequent page requests
      // see the migrated cookie. A cookie of any value takes priority over legacy storage.
      if (isLanguage(legacy) && localeCookieEntries(document.cookie).length === 0) {
        persistLanguage(legacy);
        this.localeChanged = legacy !== this.snapshot.language;
        if (this.localeChanged) this.emit();
      }
      storage?.removeItem(LANGUAGE_STORAGE_KEY);
    } catch {
      // Storage may be disabled.
    }
  }

  private apply(): void {
    if (typeof document !== "undefined")
      applyPreferences(document.documentElement, this.snapshot, this.prefersLight());
  }

  private update(next: Preferences): void {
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
      if (event.key !== THEME_STORAGE_KEY) return;
      this.update({ ...this.snapshot, theme: readTheme(this.storage()) });
    };
    window.addEventListener("storage", onStorage);
    const media = typeof window.matchMedia === "function" ? window.matchMedia(LIGHT_QUERY) : null;
    const onScheme = () => {
      if (this.snapshot.theme === "system") this.apply();
    };
    media?.addEventListener?.("change", onScheme);
    this.detach = () => {
      window.removeEventListener("storage", onStorage);
      media?.removeEventListener?.("change", onScheme);
    };
  }
}

// Standalone presentation surfaces can use the English default outside an app root.
export const preferenceStore = new PreferenceStore();
