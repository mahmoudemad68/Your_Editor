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
const FSI = "⁨";
const PDI = "⁩";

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
