import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  DEFAULT_PREFERENCES,
  LANGUAGE_STORAGE_KEY,
  PREFERENCES_BOOT_SCRIPT,
  PreferenceStore,
  THEME_STORAGE_KEY,
  applyPreferences,
  directionFor,
  preferenceStore,
  readPreferences,
  resolveTheme,
  type PreferenceStorage,
} from "./preferences";
import { SettingsScreen } from "./settings-screens";

function memoryStorage(initial: Record<string, string> = {}): PreferenceStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

function resetDocument() {
  const root = document.documentElement;
  root.setAttribute("data-theme", "dark");
  root.setAttribute("lang", "en");
  root.setAttribute("dir", "ltr");
  window.localStorage.clear();
}

afterEach(() => {
  cleanup();
  // The shared store keeps a snapshot; put it back to the defaults between tests.
  act(() => {
    preferenceStore.setTheme("dark");
    preferenceStore.setLanguage("en");
  });
  resetDocument();
});

test("stored values are validated and fall back to dark English", () => {
  assert.deepEqual(readPreferences(null), DEFAULT_PREFERENCES);
  assert.deepEqual(
    readPreferences(memoryStorage({ [THEME_STORAGE_KEY]: "neon", [LANGUAGE_STORAGE_KEY]: "fr" })),
    { theme: "dark", language: "en" },
  );
  assert.deepEqual(
    readPreferences(memoryStorage({ [THEME_STORAGE_KEY]: "light", [LANGUAGE_STORAGE_KEY]: "ar" })),
    { theme: "light", language: "ar" },
  );
  const throwing: PreferenceStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  assert.deepEqual(readPreferences(throwing), DEFAULT_PREFERENCES);
});

test("direction follows the language and system theme resolves from the media query", () => {
  assert.equal(directionFor("ar"), "rtl");
  assert.equal(directionFor("en"), "ltr");
  assert.equal(resolveTheme("system", true), "light");
  assert.equal(resolveTheme("system", false), "dark");
  assert.equal(resolveTheme("light", false), "light");
  const root = document.createElement("html");
  applyPreferences(root, { theme: "light", language: "ar" }, false);
  assert.equal(root.dataset.theme, "light");
  assert.equal(root.lang, "ar");
  assert.equal(root.dir, "rtl");
});

test("the store persists choices locally and applies them to the document", () => {
  const storage = memoryStorage();
  const store = new PreferenceStore(
    () => storage,
    () => false,
  );
  let notified = 0;
  const unsubscribe = store.subscribe(() => notified++);
  store.setTheme("light");
  store.setLanguage("ar");
  assert.equal(storage.values.get(THEME_STORAGE_KEY), "light");
  assert.equal(storage.values.get(LANGUAGE_STORAGE_KEY), "ar");
  assert.deepEqual(store.getSnapshot(), { theme: "light", language: "ar" });
  assert.deepEqual(store.getServerSnapshot(), DEFAULT_PREFERENCES);
  assert.equal(document.documentElement.getAttribute("data-theme"), "light");
  assert.equal(document.documentElement.getAttribute("dir"), "rtl");
  assert.equal(notified, 2);
  unsubscribe();

  // A fresh store (a new page load) reads the same choices back.
  const reloaded = new PreferenceStore(
    () => storage,
    () => false,
  );
  assert.deepEqual(reloaded.getSnapshot(), { theme: "light", language: "ar" });
});

test("blocked storage still applies the choice for this visit", () => {
  const store = new PreferenceStore(
    () => ({
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => undefined,
    }),
    () => false,
  );
  store.setTheme("light");
  assert.equal(store.getSnapshot().theme, "light");
  assert.equal(document.documentElement.getAttribute("data-theme"), "light");
});

test("the boot script applies stored theme and Arabic direction before hydration", () => {
  window.localStorage.setItem(THEME_STORAGE_KEY, "light");
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "ar");
  new Function(PREFERENCES_BOOT_SCRIPT)();
  assert.equal(document.documentElement.getAttribute("data-theme"), "light");
  assert.equal(document.documentElement.getAttribute("lang"), "ar");
  assert.equal(document.documentElement.getAttribute("dir"), "rtl");

  resetDocument();
  window.localStorage.setItem(THEME_STORAGE_KEY, "<script>");
  new Function(PREFERENCES_BOOT_SCRIPT)();
  assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(document.documentElement.getAttribute("dir"), "ltr");
});

// QA-UIB4R-1 (option c, interim): the round-1 body gate is rolled back. The script sets theme and
// lang/dir only, from constants, and never hides the page or schedules work.
test("the boot script is constant-only and never hides the page", () => {
  assert.doesNotMatch(
    PREFERENCES_BOOT_SCRIPT,
    /setTimeout|visibility|pending|innerHTML|eval|Function/,
  );
  assert.match(PREFERENCES_BOOT_SCRIPT, /^\(function\(\)\{try\{.*\}catch\(e\)\{\}\}\)\(\);$/);
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "ar");
  new Function(PREFERENCES_BOOT_SCRIPT)();
  const root = document.documentElement;
  assert.deepEqual(
    root
      .getAttributeNames()
      .filter((name) => !["lang", "dir", "data-theme", "class", "style"].includes(name)),
    [],
  );
  assert.equal(root.getAttribute("lang"), "ar");
  assert.equal(root.getAttribute("dir"), "rtl");
});

test("settings switch theme and language, persist them, and say account sync is unavailable", () => {
  render(<SettingsScreen />);
  assert.ok(screen.getByText(/Saving appearance to your account is not available yet/));
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
  assert.equal(window.localStorage.getItem(THEME_STORAGE_KEY), "light");
  assert.equal(document.documentElement.getAttribute("data-theme"), "light");

  fireEvent.click(screen.getByRole("radio", { name: /العربية/ }));
  assert.equal(window.localStorage.getItem(LANGUAGE_STORAGE_KEY), "ar");
  assert.equal(document.documentElement.getAttribute("dir"), "rtl");
  assert.equal(document.documentElement.getAttribute("lang"), "ar");
  // The screen re-renders in Arabic.
  assert.ok(screen.getByRole("heading", { level: 1, name: "الإعدادات" }));
});
