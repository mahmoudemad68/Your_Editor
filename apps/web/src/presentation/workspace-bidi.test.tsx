import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ProjectApi, ProjectRecord } from "../project-contract";
import { Dashboard } from "./dashboard";
import { autoDir, isolate, messagesFor } from "./i18n";
import { preferenceStore } from "./preferences";
import { CreativeDefaults, ProjectScreen } from "./project-screen";

/** QA-UIB4-2: user text keeps its own direction inside the Arabic (RTL) interface. */
const ID = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const NAME = "Launch cut (v2)!";
const FSI = "\u2068";
const PDI = "\u2069";

afterEach(() => {
  cleanup();
  act(() => preferenceStore.setLanguage("en"));
  window.localStorage.clear();
});

const notUsed = async () => ({ ok: false as const, status: 500, message: "not used" });

function api(records: readonly ProjectRecord[]): ProjectApi {
  return {
    listProjects: async () => ({ ok: true, data: records }),
    createProject: notUsed,
    renameProject: notUsed,
    deleteProject: notUsed,
    beginUpload: notUsed,
    completeUpload: notUsed,
    getMediaDetails: notUsed,
  };
}

const OWNED: ProjectRecord = {
  id: ID,
  name: NAME,
  role: "owner",
  createdAt: "1700000000000",
  updatedAt: "1700000000000",
};

test("isolate wraps text in FSI … PDI and autoDir applies only to non-empty text", () => {
  assert.equal(isolate(NAME), `${FSI}${NAME}${PDI}`);
  assert.equal(autoDir(""), undefined);
  assert.equal(autoDir("   "), undefined);
  assert.equal(autoDir(NAME), "auto");
  assert.equal(autoDir("مشروع"), "auto");
});

test("every template that interpolates a project name isolates it, in both languages", () => {
  for (const language of ["en", "ar"] as const) {
    const t = messagesFor(language);
    for (const text of [
      t.project.deleteTitle(NAME),
      t.project.deleteBody(NAME),
      t.dashboard.deleteDescription(NAME),
      t.onboarding.created(NAME),
    ]) {
      assert.ok(text.includes(`${FSI}${NAME}${PDI}`), `${language}: ${text}`);
    }
  }
  assert.equal(messagesFor("ar").project.deleteTitle(NAME), `حذف «${FSI}${NAME}${PDI}»؟`);
});

test("in Arabic the project page isolates the name in the heading, breadcrumb and rename field", async () => {
  act(() => preferenceStore.setLanguage("ar"));
  render(<ProjectScreen projectId={ID} api={api([OWNED])} initialTab="settings" />);
  const heading = await screen.findByRole("heading", { level: 1, name: NAME });
  const bdi = heading.querySelector("bdi");
  assert.ok(bdi, "the h1 name is a <bdi>");
  assert.equal(bdi.textContent, NAME);
  // The heading keeps the interface direction (alignment); only the name is isolated.
  assert.equal(heading.getAttribute("dir"), null);
  const crumb = within(
    screen.getByRole("navigation", { name: messagesFor("ar").project.breadcrumb }),
  );
  assert.equal(crumb.getByText(NAME).tagName, "BDI");
  const field = screen.getByRole("textbox") as HTMLInputElement;
  assert.equal(field.value, NAME);
  assert.equal(field.getAttribute("dir"), "auto");
  fireEvent.change(field, { target: { value: "" } });
  assert.equal(field.getAttribute("dir"), null, "an empty field follows the interface direction");
});

test("in Arabic the duration choices use an Arabic unit instead of a Latin '45 s'", () => {
  act(() => preferenceStore.setLanguage("ar"));
  render(<CreativeDefaults live />);
  const options = screen.getAllByRole("option").map((option) => option.textContent);
  assert.ok(options.includes("45 ثانية"), options.join(", "));
  assert.ok(!options.some((text) => /^\d+ s$/.test(text ?? "")));
  cleanup();
  act(() => preferenceStore.setLanguage("en"));
  render(<CreativeDefaults live />);
  assert.ok(screen.getAllByRole("option").some((option) => option.textContent === "45 s"));
});

test("dashboard cards and the list view isolate project names", async () => {
  act(() => preferenceStore.setLanguage("ar"));
  render(<Dashboard api={api([OWNED])} />);
  const heading = await screen.findByRole("heading", { level: 3, name: NAME });
  assert.equal(heading.querySelector("bdi")?.textContent, NAME);
  fireEvent.click(screen.getByRole("radio", { name: messagesFor("ar").dashboard.list }));
  const link = within(screen.getByRole("table")).getByRole("link", { name: NAME });
  assert.equal(link.querySelector("bdi")?.textContent, NAME);
});

// QA-UIB4R-2: a name's own bidi controls must not escape the application's isolation.
const ch = (...codePoints: number[]) => String.fromCodePoint(...codePoints);
const CONTROLS = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
];
const CONTROL_PATTERN = new RegExp(`[${CONTROLS.map((cp) => ch(cp)).join("")}]`, "gu");
const controlsIn = (text: string | null) => text?.match(CONTROL_PATTERN)?.length ?? 0;
/** QA's reproduction: the name's own PDI closes the helper's FSI, then RLO overrides the rest. */
const CRAFTED = `abc${ch(0x2069, 0x202e)} escaped? 123`;
const SHOWN = "abc escaped? 123";

function record(name: string, role: ProjectRecord["role"] = "owner"): ProjectRecord {
  return { ...OWNED, name, role };
}

test("every name template in both catalogs keeps only the application's isolate pair", () => {
  for (const language of ["en", "ar"] as const) {
    const t = messagesFor(language);
    const templates = [
      t.project.deleteTitle,
      t.project.deleteBody,
      t.project.deleteNamed,
      t.dashboard.deleteDescription,
      t.onboarding.created,
    ];
    for (const template of templates) {
      for (const cp of CONTROLS) {
        const raw = `${ch(cp)}abc${ch(cp, 0x2069, 0x202e)} escaped? 123${ch(cp, cp)}`;
        const text = template(raw);
        assert.equal(controlsIn(text), 2, `${language} U+${cp.toString(16)}: ${text}`);
        assert.ok(text.includes(`${FSI}${SHOWN}${PDI}`), `${language}: ${text}`);
      }
      // Arabic, digits and joiners inside the name are untouched.
      const arabic = `حلقة ٣${ch(0x200d)} (v2)`;
      assert.ok(template(arabic).includes(`${FSI}${arabic}${PDI}`));
    }
  }
});

for (const language of ["en", "ar"] as const) {
  test(`${language}: a crafted name is cleaned on cards, the list, its delete label and dialog`, async () => {
    act(() => preferenceStore.setLanguage(language));
    const t = messagesFor(language);
    render(<Dashboard api={api([record(CRAFTED)])} />);
    const heading = await screen.findByRole("heading", { level: 3, name: SHOWN });
    const bdi = heading.querySelector("bdi");
    assert.equal(bdi?.textContent, SHOWN);
    assert.equal(bdi?.getAttribute("dir"), "auto");

    // Card delete → dialog title and description.
    fireEvent.click(
      within(heading.closest("article")!).getByRole("button", { name: t.dashboard.delete }),
    );
    const dialog = screen.getByRole("dialog", { name: t.project.deleteTitle(SHOWN) });
    assert.equal(controlsIn(dialog.textContent), 4, "title and description: one pair each");
    assert.ok(within(dialog).getByText(t.dashboard.deleteDescription(SHOWN)));
    fireEvent.click(within(dialog).getByRole("button", { name: t.common.cancel }));

    // List view: link text and the Owner's delete accessible label.
    fireEvent.click(screen.getByRole("radio", { name: t.dashboard.list }));
    const table = within(screen.getByRole("table"));
    assert.equal(table.getByRole("link", { name: SHOWN }).textContent, SHOWN);
    const remove = table.getByRole("button", {
      name: `${t.dashboard.delete} ${FSI}${SHOWN}${PDI}`,
    });
    assert.equal(controlsIn(remove.getAttribute("aria-label")), 2);
  });
}

test("the project page shows the cleaned name but edits and saves the raw value", async () => {
  const calls: string[] = [];
  const projectApi: ProjectApi = {
    ...api([record(CRAFTED)]),
    renameProject: async (_id, name) => {
      calls.push(name);
      return { ok: true, data: record(name) };
    },
  };
  render(<ProjectScreen projectId={ID} api={projectApi} initialTab="settings" />);
  const heading = await screen.findByRole("heading", { level: 1, name: SHOWN });
  assert.equal(controlsIn(heading.textContent), 0);
  const crumb = within(
    screen.getByRole("navigation", { name: messagesFor("en").project.breadcrumb }),
  );
  assert.equal(crumb.getByText(SHOWN).tagName, "BDI");
  const field = screen.getByRole("textbox", { name: "Project name" }) as HTMLInputElement;
  assert.equal(field.value, CRAFTED, "the input keeps the raw value");
  const next = `${CRAFTED} two`;
  fireEvent.change(field, { target: { value: next } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await screen.findByText("Name saved.");
  assert.deepEqual(calls, [next], "the request carries the raw value");
  await screen.findByRole("heading", { level: 1, name: `${SHOWN} two` });
  // The confirmation dialog is named from the cleaned value with one isolate pair.
  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
  const dialog = screen.getByRole("dialog", { name: `Delete “${FSI}${SHOWN} two${PDI}”?` });
  assert.equal(controlsIn(dialog.textContent), 4);
});

test("a name of only controls shows the localized fallback; line breaks become spaces", async () => {
  const onlyControls = CONTROLS.map((cp) => ch(cp)).join("");
  render(
    <Dashboard
      api={api([
        record(onlyControls),
        {
          ...record(`Line one\nLine two${ch(0x2029)}end`),
          id: "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e50",
        },
      ])}
    />,
  );
  await screen.findByRole("heading", { level: 3, name: "Untitled project" });
  assert.ok(screen.getByRole("heading", { level: 3, name: "Line one Line two end" }));
  cleanup();
  act(() => preferenceStore.setLanguage("ar"));
  render(<ProjectScreen projectId={ID} api={api([record(onlyControls)])} initialTab="settings" />);
  await screen.findByRole("heading", { level: 1, name: messagesFor("ar").common.untitledProject });
});
