import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ProjectApi, ProjectRecord } from "../project-contract";
import { Dashboard, RECENT_THRESHOLD, arrangeProjects } from "./dashboard";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function project(n: number, role: ProjectRecord["role"], name: string): ProjectRecord {
  const id = `018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e${n.toString(16).padStart(2, "0")}`;
  return {
    id,
    name,
    role,
    createdAt: String(1_700_000_000_000 + n * 1000),
    updatedAt: String(1_700_000_000_000 + (100 - n) * 1000),
  };
}

const notUsed = async () => ({ ok: false as const, status: 500, message: "not used" });

function api(projects: readonly ProjectRecord[]): ProjectApi {
  return {
    listProjects: async () => ({ ok: true, data: projects }),
    createProject: notUsed,
    renameProject: notUsed,
    deleteProject: notUsed,
    beginUpload: notUsed,
    completeUpload: notUsed,
    getMediaDetails: notUsed,
  };
}

const THREE = [
  project(1, "owner", "Cairo at First Light"),
  project(2, "editor", "Studio interview"),
  project(3, "viewer", "Alexandria field notes"),
];

test("projects can be searched, filtered by role and sorted in the browser", () => {
  const names = (list: ProjectRecord[]) => list.map((item) => item.name);
  assert.deepEqual(names(arrangeProjects(THREE, "  STUDIO ", "all", "updated", "en")), [
    "Studio interview",
  ]);
  assert.deepEqual(names(arrangeProjects(THREE, "", "viewer", "updated", "en")), [
    "Alexandria field notes",
  ]);
  assert.deepEqual(names(arrangeProjects(THREE, "", "all", "name-asc", "en")), [
    "Alexandria field notes",
    "Cairo at First Light",
    "Studio interview",
  ]);
  assert.deepEqual(names(arrangeProjects(THREE, "", "all", "created", "en")), [
    "Alexandria field notes",
    "Studio interview",
    "Cairo at First Light",
  ]);
  assert.deepEqual(names(arrangeProjects(THREE, "", "all", "updated", "en")), [
    "Cairo at First Light",
    "Studio interview",
    "Alexandria field notes",
  ]);
});

test("a short list has no Recent section, so projects are not shown twice", async () => {
  render(<Dashboard api={api(THREE)} />);
  await screen.findByRole("heading", { name: "Cairo at First Light" });
  assert.equal(screen.queryByRole("heading", { name: "Recent projects" }), null);
  assert.equal(screen.getAllByRole("heading", { name: "Cairo at First Light" }).length, 1);
  assert.ok(screen.getByText("3 projects"));
});

test("a long list adds a Recent section above all projects", async () => {
  const many = Array.from({ length: RECENT_THRESHOLD + 1 }, (_, index) =>
    project(index + 1, "owner", `Project ${index + 1}`),
  );
  render(<Dashboard api={api(many)} />);
  await screen.findByRole("heading", { name: "Recent projects" });
  assert.ok(screen.getByRole("heading", { name: "All projects" }));
  // Searching hides Recent so the results are the only list.
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Project 7" } });
  assert.equal(screen.queryByRole("heading", { name: "Recent projects" }), null);
});

test("no matches offers to clear search and filters", async () => {
  render(<Dashboard api={api(THREE)} />);
  await screen.findByRole("heading", { name: "Studio interview" });
  fireEvent.change(screen.getByLabelText("Your role"), { target: { value: "viewer" } });
  assert.equal(screen.queryByRole("heading", { name: "Studio interview" }), null);
  assert.ok(screen.getByRole("heading", { name: "Alexandria field notes" }));

  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "zzz" } });
  await screen.findByRole("heading", { name: "No projects match" });
  fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
  assert.ok(screen.getByRole("heading", { name: "Studio interview" }));
  assert.equal((screen.getByLabelText("Search") as HTMLInputElement).value, "");
  assert.equal((screen.getByLabelText("Your role") as HTMLSelectElement).value, "all");
});

test("the list view is a table and the choice is remembered on this device", async () => {
  render(<Dashboard api={api(THREE)} />);
  await screen.findByRole("heading", { name: "Studio interview" });
  fireEvent.click(screen.getByRole("radio", { name: "List" }));
  const table = screen.getByRole("table");
  assert.ok(within(table).getByRole("columnheader", { name: "Name" }));
  assert.ok(within(table).getByText("Studio interview"));
  assert.equal(window.localStorage.getItem("editagent:dashboard-view"), "list");
  cleanup();
  render(<Dashboard api={api(THREE)} />);
  await screen.findByRole("table");
});

test("the empty state offers creation and the optional guided setup", async () => {
  render(<Dashboard api={api([])} />);
  await screen.findByRole("heading", { name: "No projects yet" });
  assert.equal(
    screen.getByRole("link", { name: "Start guided setup" }).getAttribute("href"),
    "/onboarding",
  );
  assert.ok(screen.getAllByRole("button", { name: "Create project" }).length >= 1);
});

test("a service failure is an error state, not an empty list", async () => {
  const failing: ProjectApi = {
    ...api([]),
    listProjects: async () => ({
      ok: false,
      status: 502,
      message: "The Project service could not be reached.",
    }),
  };
  render(<Dashboard api={failing} />);
  await screen.findByRole("heading", { name: "Projects could not be loaded" });
  assert.equal(screen.queryByRole("heading", { name: "No projects yet" }), null);
  assert.ok(screen.getByRole("button", { name: "Retry" }));
});
