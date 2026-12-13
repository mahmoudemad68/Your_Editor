import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JobEvent } from "@editagent/schemas";
import {
  DEMO_LABEL,
  LIVE_WORKSPACE_MODE,
  type DemoWorkspaceMode,
} from "../../contracts/workspace-mode";
import { applyJobEvent, isActive, type ActivityItem } from "./activity";
import { AccessPanel } from "./access-panel";
import { CommandPalette } from "./command-palette";
import { OfflineBanner } from "./offline-banner";
import { RouteLoading } from "./route-loading";
import { workspaceShortcut } from "./shortcut-keys";
import { ProjectActivityProvider, useWorkspaceActivity } from "./use-project-activity";
import type { JobEventStream } from "../../job-contract";
import {
  accessFromResponse,
  clearDemoStorage,
  projectRole,
  projectScope,
  retryDeadline,
} from "./workspace-access";

afterEach(cleanup);

const project = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e01";
const jobId = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e02";
const base = {
  schemaVersion: 1,
  jobType: "render.remotion",
  projectId: project,
  jobId,
  eventId: `${jobId}:1`,
  sequence: 1,
  attempt: 1,
  occurredAt: "2026-12-11T09:00:00Z",
} as const;
const progress: JobEvent = { ...base, kind: "progress", stage: "finalizing", percentage: 27 };

test("project activity rejects foreign and stale events and uses only reported progress", () => {
  const empty: readonly ActivityItem[] = [];
  assert.equal(applyJobEvent(empty, "other-project", progress), empty);
  const queued = applyJobEvent(empty, project, {
    ...base,
    kind: "state",
    status: "Queued",
    attempt: 0,
  });
  assert.equal(queued[0]?.progress, undefined);
  const running = applyJobEvent(queued, project, {
    ...progress,
    eventId: `${jobId}:2`,
    sequence: 2,
  });
  assert.equal(running[0]?.progress, 27);
  assert.equal(running.filter(isActive).length, 1);
  assert.equal(applyJobEvent(running, project, progress), running);
  const complete = applyJobEvent(running, project, {
    ...base,
    eventId: `${jobId}:3`,
    sequence: 3,
    kind: "state",
    status: "Completed",
  });
  assert.equal(complete[0]?.status, "ready");
  assert.equal(complete[0]?.progress, undefined);
  assert.equal(complete.filter(isActive).length, 0);
  assert.equal(applyJobEvent(complete, project, { ...progress, sequence: 4 }), complete);
});

test("project activity survives in-project page changes and opens the stream only on demand", () => {
  type Listener = Parameters<JobEventStream["subscribe"]>[1];
  const listeners = new Set<Listener>();
  let subscriptions = 0;
  const stream: JobEventStream = {
    subscribe(_projectId, listener) {
      subscriptions++;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  let activity: ReturnType<typeof useWorkspaceActivity> | undefined;
  function Page({ name }: { name: string }) {
    activity = useWorkspaceActivity();
    return <p data-page={name}>{activity.items.length}</p>;
  }
  const tree = (page: string, id = project) => (
    <ProjectActivityProvider key={id} projectId={id} stream={stream}>
      <Page key={page} name={page} />
    </ProjectActivityProvider>
  );
  const view = render(tree("media"));
  assert.equal(subscriptions, 0, "no project page holds the stream before a pane needs it");
  act(() => activity!.track(true));
  assert.equal(subscriptions, 1);
  act(() => listeners.forEach((listener) => listener.event(progress)));
  assert.equal(activity!.items.length, 1);
  // A different page in the same project remounts the page, not the provider (QA-UIB9a-1).
  view.rerender(tree("runs"));
  assert.equal(document.querySelector("[data-page=runs]")?.textContent, "1");
  assert.equal(subscriptions, 1);
  // Another project starts empty and untracked; the old subscription is released.
  view.rerender(tree("media", "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e09"));
  assert.equal(activity!.items.length, 0);
  assert.equal(listeners.size, 0);
});

test("project scope separates demo routes and access comes from a returned project role", () => {
  const sample = "demo_project_podcast_en";
  const mode: DemoWorkspaceMode = {
    kind: "demo",
    label: DEMO_LABEL,
    scenarioId: "podcast-en",
    provenance: {
      kind: "synthetic-fixture",
      simulated: true,
      fixtureId: "podcast-en",
      fixtureVersion: "1",
      author: "",
      license: "",
      note: "",
    },
  };
  assert.equal(projectScope(`/projects/${sample}`, LIVE_WORKSPACE_MODE), null);
  assert.equal(
    projectScope(`/projects/${project.toUpperCase()}/editor`, LIVE_WORKSPACE_MODE)?.id,
    project,
  );
  assert.equal(projectScope(`/projects/${project}`, mode, sample), null);
  assert.equal(
    projectScope(`/demo/projects/${sample}/editor`, mode, sample)?.renders,
    `/demo/projects/${sample}/renders`,
  );
  const scenarioProject = `/demo/workspaces/podcast-en/projects/${sample}`;
  assert.equal(projectScope(scenarioProject, mode, sample)?.media, `${scenarioProject}?tab=media`);
  assert.equal(projectScope(scenarioProject, mode, sample)?.runs, `${scenarioProject}?tab=runs`);
  assert.equal(
    projectScope(scenarioProject, mode, sample)?.renders,
    `${scenarioProject}?tab=renders`,
  );
  assert.equal(
    projectScope("/demo/workspaces/podcast-en/projects/demo_project_1", mode, sample)?.editor,
    null,
  );
  assert.deepEqual(projectRole([{ id: project, role: "viewer" }], project), {
    kind: "ready",
    role: "viewer",
  });
  assert.deepEqual(projectRole([{ id: jobId, role: "owner" }], project), { kind: "unavailable" });
  // A malformed list is a generic error, not "you are not a member" (QA-UIB9a-5).
  for (const malformed of [
    { projects: [] },
    null,
    [{ id: project, role: "operator" }],
    [{ id: 5, role: null }],
    [
      { id: jobId, role: "owner" },
      { id: "../x", role: "owner" },
    ],
  ])
    assert.deepEqual(projectRole(malformed, project), { kind: "error" });
});

test("rate limits honor delta seconds, HTTP date and generic BFF fallback", async () => {
  const now = Date.parse("Fri, 11 Dec 2026 09:00:00 GMT");
  assert.equal(retryDeadline("45", now), now + 45_000);
  assert.equal(retryDeadline("Fri, 11 Dec 2026 09:00:45 GMT", now), now + 45_000);
  assert.equal(retryDeadline("Fri, 11 Dec 2026 08:59:00 GMT", now), now);
  for (const invalid of [null, "-1", "0.5", "Infinity", "2026-12-11"])
    assert.equal(retryDeadline(invalid, now), null);
  // Waits are capped at one hour so Retry cannot stay disabled indefinitely (QA-UIB9a-4).
  assert.equal(retryDeadline("90071992547409999", now), now + 3_600_000);
  assert.equal(retryDeadline("99999999", now), now + 3_600_000);
  assert.equal(retryDeadline("Fri, 11 Dec 2099 09:00:00 GMT", now), now + 3_600_000);

  const header = new Date(Date.now() + 120_000).toUTCString();
  assert.deepEqual(
    await accessFromResponse(
      new Response(null, { status: 429, headers: { "Retry-After": header } }),
      project,
    ),
    { kind: "limited", retryAt: Date.parse(header) },
  );
  assert.deepEqual(await accessFromResponse(Response.json({ ok: false, status: 429 }), project), {
    kind: "limited",
    retryAt: null,
  });
  assert.deepEqual(await accessFromResponse(Response.json({ ok: false, status: 503 }), project), {
    kind: "maintenance",
  });
  for (const status of [403, 404])
    assert.deepEqual(
      await accessFromResponse(Response.json({ ok: false, status, message: "secret" }), project),
      { kind: "unavailable" },
    );
});

test("Retry is disabled during a known cooldown and enabled for a generic rate limit", () => {
  let retries = 0;
  const retry = () => retries++;
  const props = { retry, home: "/", close: () => {} };
  const { rerender } = render(
    <AccessPanel {...props} access={{ kind: "limited", retryAt: Date.now() + 30_000 }} />,
  );
  const action = screen.getByRole<HTMLButtonElement>("button", { name: "Try again" });
  assert.ok(action.disabled);
  fireEvent.click(action);
  assert.equal(retries, 0);
  rerender(<AccessPanel {...props} access={{ kind: "limited", retryAt: null }} />);
  assert.equal(action.disabled, false);
  fireEvent.click(action);
  assert.equal(retries, 1);
});

test("palette keeps DOM focus on the combobox and selects the active row by keyboard", () => {
  const chosen: string[] = [];
  render(
    <CommandPalette
      commands={["Projects", "Media", "Keyboard shortcuts"].map((label) => ({
        id: label,
        label,
        run: () => chosen.push(label),
      }))}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Search commands" });
  assert.equal(document.activeElement, input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const row = screen.getByRole("option", { name: "Media" });
  assert.equal(input.getAttribute("aria-activedescendant"), row.id);
  assert.equal(row.getAttribute("aria-selected"), "true");
  assert.equal(document.activeElement, input);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  assert.deepEqual(chosen, []);
  fireEvent.keyDown(input, { key: "Enter" });
  assert.deepEqual(chosen, ["Media"]);
  fireEvent.change(input, { target: { value: "no matches" } });
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(input.hasAttribute("aria-activedescendant"), false);
  assert.ok(screen.getByText("No commands match your search."));
});

test("workspace hotkeys leave editable controls, composing text and consumed events alone", () => {
  const key = (event: KeyboardEventInit, target: HTMLElement = document.body) => {
    const keyboardEvent = new KeyboardEvent("keydown", { bubbles: true, ...event });
    Object.defineProperty(keyboardEvent, "target", { value: target });
    return workspaceShortcut(keyboardEvent);
  };
  assert.equal(key({ key: "k", ctrlKey: true }), "palette");
  assert.equal(key({ key: "k", metaKey: true }), "palette");
  assert.equal(key({ key: "?", shiftKey: true }), "shortcuts");
  // Arabic layout: the physical K key types ن and Shift+/ types ؟ (QA-UIB9a-2).
  assert.equal(key({ key: "ن", code: "KeyK", ctrlKey: true }), "palette");
  assert.equal(key({ key: "ن", code: "KeyK" }), undefined);
  assert.equal(key({ key: "؟", code: "Slash", shiftKey: true }), "shortcuts");
  assert.equal(key({ key: "?", isComposing: true }), undefined);
  assert.equal(key({ key: "?", repeat: true }), undefined);
  for (const tag of ["input", "textarea", "select"]) {
    const target = document.createElement(tag);
    assert.equal(key({ key: "k", ctrlKey: true }, target), undefined);
    assert.equal(key({ key: "?" }, target), undefined);
    assert.equal(key({ key: "ن", code: "KeyK", ctrlKey: true }, target), undefined);
    assert.equal(key({ key: "؟", code: "Slash", shiftKey: true }, target), undefined);
  }
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "plaintext-only");
  const child = editable.appendChild(document.createElement("span"));
  assert.equal(key({ key: "?" }, child), undefined);
});

test("demo reset deletes just the namespaced keys with compaction during deletion", () => {
  const values = new Map([
    ["editagent-demo:podcast:v1:draft", "fixture"],
    ["editagent-demo:other:v2:jobs", "jobs"],
    ["editagent-demo:other:v2:media-library", "legacy media"],
    ["editagent:theme", "light"],
    ["editagent-demo", "unrelated"],
    ["live-draft", "live"],
  ]);
  clearDemoStorage({
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (name) => {
      values.delete(name);
    },
  });
  assert.deepEqual(
    [...values],
    [
      ["editagent-demo:other:v2:media-library", "legacy media"],
      ["editagent:theme", "light"],
      ["editagent-demo", "unrelated"],
      ["live-draft", "live"],
    ],
  );
});

test("the offline banner follows connectivity and makes no save claim", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let online = true;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      get onLine() {
        return online;
      },
    },
  });
  try {
    render(<OfflineBanner />);
    assert.equal(screen.queryByText(/reconnect before trying to save/), null);
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    assert.ok(screen.getByText("Keep this tab open and reconnect before trying to save changes."));
    assert.equal(screen.queryByText(/draft/i), null);
    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    assert.equal(screen.queryByText(/reconnect before trying to save/), null);
    assert.equal(screen.getByRole("status").textContent, "Back online");
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

test("each loading layout has a named status and decorative skeletons", () => {
  for (const kind of ["list", "detail", "editor"] as const) {
    const view = render(<RouteLoading kind={kind} />);
    assert.equal(screen.getByRole("heading", { level: 1 }).tagName, "H1");
    assert.ok(screen.getByRole("status").textContent?.includes("Loading the workspace"));
    assert.equal(
      view.container.querySelector('[aria-busy="true"]')?.getAttribute("aria-hidden"),
      "true",
    );
    view.unmount();
  }
});
