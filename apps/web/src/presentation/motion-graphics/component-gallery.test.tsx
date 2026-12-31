import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, before, test } from "node:test";
import { builtinComponents } from "@editagent/composition";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Language } from "../preferences";
import { PreferencesProvider } from "../preferences-provider";
import { ComponentGallery } from "./component-gallery";

// The first load of Remotion can take seconds on a busy machine; the tests time what follows it.
before(async () => {
  await Promise.all([
    import("@remotion/player"),
    import("@editagent/composition/react"),
    import("@editagent/composition"),
  ]);
});

/** happy-dom has no FontFace. */
const fontUrls: string[] = [];
let fontsWork = true;
Object.defineProperty(globalThis, "FontFace", {
  configurable: true,
  value: class {
    constructor(_family: string, url: string) {
      fontUrls.push(url);
    }
    load() {
      return fontsWork ? Promise.resolve() : Promise.reject(new Error("no font"));
    }
  },
});
Object.defineProperty(document, "fonts", {
  configurable: true,
  value: { add: () => undefined, delete: () => undefined },
});
afterEach(() => {
  cleanup();
  fontUrls.length = 0;
  fontsWork = true;
});

const open = (language: Language = "en") =>
  render(
    <PreferencesProvider language={language}>
      <ComponentGallery components={builtinComponents.list()} />
    </PreferencesProvider>,
  );

test("the gallery shows every component package, and nothing moves by itself", async () => {
  open();
  // The callout has a second picture for its other shape.
  const names = builtinComponents.list().map(({ name }) => name);
  assert.equal(screen.getAllByRole("listitem").length, names.length + 1);
  const pictures = await screen.findAllByRole("img", { name: /^Preview of/ });
  assert.equal(pictures.length, names.length + 1);
  for (const name of names) assert.ok(screen.getAllByText(`${name}@1.0.0`).length > 0, name);
  assert.ok(
    screen.getByRole("img", {
      name: "Preview of Lower third. Text: Salma Hassan — Product designer",
    }),
  );
  assert.equal(screen.getAllByRole("button", { name: /^Play / }).length, pictures.length);
  assert.equal(screen.queryByRole("button", { name: /^Pause / }), null);
});

test("Play and Pause belong to one picture, and another shape starts at rest", async () => {
  open();
  const button = await screen.findByRole("button", { name: "Play Keyword" });
  fireEvent.click(button);
  assert.equal(screen.getAllByRole("button", { name: /^Pause / }).length, 1);
  fireEvent.click(screen.getByRole("button", { name: "Pause Keyword" }));
  fireEvent.click(screen.getByRole("button", { name: "Play Keyword" }));
  fireEvent.click(screen.getByRole("radio", { name: "Landscape 16:9" }));
  assert.equal(screen.queryByRole("button", { name: /^Pause / }), null);
});

test("the Arabic page starts with Arabic sample text, and the reader can change it", async () => {
  open("ar");
  const sample = screen.getByRole("radiogroup", { name: "النص التجريبي" });
  assert.equal(
    within(sample).getByRole("radio", { name: "العربية" }).getAttribute("aria-checked"),
    "true",
  );
  assert.ok(await screen.findByRole("img", { name: "معاينة كلمة بارزة. النص: التركيز" }));
  fireEvent.click(within(sample).getByRole("radio", { name: "الإنجليزية" }));
  assert.ok(screen.getByRole("img", { name: "معاينة كلمة بارزة. النص: Focus" }));
});

test("a font that fails is reported, and the reader can try again", async () => {
  fontsWork = false;
  open();
  assert.match((await screen.findByRole("alert")).textContent, /could not be loaded/);
  for (const url of fontUrls)
    assert.match(url, /^url\("\/demo\/components\/fonts\/(montserrat|cairo|inter)"\)$/);
  fontsWork = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => assert.ok(screen.getAllByRole("img", { name: /^Preview of/ }).length));
  assert.equal(screen.queryByRole("alert"), null);
});
