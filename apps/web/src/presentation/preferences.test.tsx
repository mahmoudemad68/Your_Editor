import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  DEFAULT_PREFERENCES,
  LANGUAGE_STORAGE_KEY,
  PREFERENCES_BOOT_SCRIPT,
  PREFERENCES_PENDING_ATTRIBUTE,
  PREFERENCES_REVEAL_TIMEOUT_MS,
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
import { PreferencesReady } from "./preferences-ready";
import { messagesFor } from "./i18n";
import { useSyncExternalStore } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";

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
  root.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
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
  assert.equal(document.documentElement.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false);
});

// QA-UIB4-3: the server HTML is English, so lang="ar" dir="rtl" must never be shown with it.
test("for stored Arabic the boot script hides the page until Arabic renders; English is never hidden", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = document.documentElement;
  new Function(PREFERENCES_BOOT_SCRIPT)();
  assert.equal(root.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false, "no preference");

  for (const value of ["en", "AR", "ar ", '"><img src=x onerror=alert(1)>']) {
    resetDocument();
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, value);
    new Function(PREFERENCES_BOOT_SCRIPT)();
    assert.equal(root.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false, value);
    assert.equal(root.getAttribute("lang"), "en", value);
  }

  resetDocument();
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "ar");
  new Function(PREFERENCES_BOOT_SCRIPT)();
  assert.equal(root.getAttribute(PREFERENCES_PENDING_ATTRIBUTE), "");
  assert.equal(root.getAttribute("lang"), "ar");
  assert.equal(root.getAttribute("dir"), "rtl");
  // Failsafe without hydration: reveal the English HTML with a matching lang and dir.
  t.mock.timers.tick(PREFERENCES_REVEAL_TIMEOUT_MS - 1);
  assert.equal(root.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), true);
  t.mock.timers.tick(1);
  assert.equal(root.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false);
  assert.equal(root.getAttribute("lang"), "en");
  assert.equal(root.getAttribute("dir"), "ltr");

  // Once the client has revealed the page, the failsafe does nothing.
  resetDocument();
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "ar");
  new Function(PREFERENCES_BOOT_SCRIPT)();
  root.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
  t.mock.timers.tick(PREFERENCES_REVEAL_TIMEOUT_MS);
  assert.equal(root.getAttribute("lang"), "ar");
  assert.equal(root.getAttribute("dir"), "rtl");
});

test("the boot script interpolates only constants", () => {
  assert.doesNotMatch(PREFERENCES_BOOT_SCRIPT, /innerHTML|document\.write|eval|Function/);
  assert.match(PREFERENCES_BOOT_SCRIPT, /^\(function\(\)\{try\{.*\}catch\(e\)\{\}\}\)\(\);$/);
});

test("hydration reveals the page only after the stored language's strings render", async () => {
  const root = document.documentElement;
  const store = new PreferenceStore(() => memoryStorage({ [LANGUAGE_STORAGE_KEY]: "ar" }));
  function Title() {
    const preferences = useSyncExternalStore(
      store.subscribe,
      store.getSnapshot,
      store.getServerSnapshot,
    );
    return <h1>{messagesFor(preferences.language).auth.signInTitle}</h1>;
  }
  const tree = (
    <>
      <PreferencesReady store={store} />
      <Title />
    </>
  );
  // The server always renders the English default.
  const container = document.createElement("div");
  container.innerHTML = renderToString(tree);
  document.body.append(container);
  assert.equal(container.textContent, messagesFor("en").auth.signInTitle);
  // What the boot script does for stored Arabic.
  root.setAttribute("lang", "ar");
  root.setAttribute("dir", "rtl");
  root.setAttribute(PREFERENCES_PENDING_ATTRIBUTE, "");

  const shown: string[] = [];
  const removeAttribute = root.removeAttribute.bind(root);
  root.removeAttribute = (name: string) => {
    if (name === PREFERENCES_PENDING_ATTRIBUTE) shown.push(container.textContent ?? "");
    removeAttribute(name);
  };
  try {
    let hydrated: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      hydrated = hydrateRoot(container, tree);
    });
    assert.deepEqual(shown, [messagesFor("ar").auth.signInTitle], "revealed once, with Arabic");
    assert.equal(root.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false);
    assert.equal(root.getAttribute("lang"), "ar");
    assert.equal(root.getAttribute("dir"), "rtl");
    act(() => hydrated?.unmount());
  } finally {
    root.removeAttribute = removeAttribute;
    container.remove();
  }
});

test("an English visitor's page is never marked pending and stays visible", () => {
  const store = new PreferenceStore(() => memoryStorage());
  render(<PreferencesReady store={store} />);
  assert.equal(document.documentElement.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE), false);
  assert.equal(document.documentElement.getAttribute("lang"), "en");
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
