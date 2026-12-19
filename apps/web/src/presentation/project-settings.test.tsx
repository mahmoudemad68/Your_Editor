import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiResult, ProjectApi, ProjectRecord } from "../project-contract";
import { PreferencesProvider } from "./preferences-provider";
import { ProjectScreen, ProjectSettingsPanel } from "./project-screen";

afterEach(cleanup);

const ID = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const OTHER_ID = "018f6b6e-7c3a-7fff-8d3e-9c0b1a2d3e4f";

function project(role: ProjectRecord["role"], name = "Launch"): ProjectRecord {
  return { id: ID, name, role, createdAt: "1700000000000", updatedAt: "1700000000000" };
}

const notUsed = async () => ({ ok: false as const, status: 500, message: "not used" });

function fakeApi(overrides: Partial<ProjectApi> = {}): ProjectApi {
  return {
    listProjects: notUsed,
    createProject: notUsed,
    renameProject: notUsed,
    deleteProject: notUsed,
    beginUpload: notUsed,
    completeUpload: notUsed,
    getMediaDetails: notUsed,
    ...overrides,
  };
}

function settings(record: ProjectRecord, api: ProjectApi, onDeleted = () => {}) {
  return render(
    <ProjectSettingsPanel
      project={record}
      api={api}
      onRenamed={() => {}}
      onDeleted={onDeleted}
      defaults={null}
    />,
  );
}

for (const role of ["owner", "editor"] as const) {
  test(`${role} can rename; the confirmed name comes from the API`, async () => {
    const calls: [string, string][] = [];
    const api = fakeApi({
      renameProject: async (id, name) => {
        calls.push([id, name]);
        return { ok: true, data: { ...project(role), name: "Launch v2" } };
      },
    });
    settings(project(role), api);
    const field = screen.getByRole("textbox", { name: "Project name" });
    assert.equal(field.hasAttribute("readonly"), false);
    fireEvent.change(field, { target: { value: "  Launch v2  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByText("Name saved.");
    assert.deepEqual(calls, [[ID, "Launch v2"]]);
  });
}

test("a demo rename reconciles the saved name while preserving a draft", async () => {
  const calls: string[] = [];
  const api = fakeApi({
    subscribe: () => () => {},
    renameProject: async (_id, name) => {
      calls.push(name);
      return { ok: true, data: project("owner", name) };
    },
  });
  const panel = (name: string) => (
    <ProjectSettingsPanel
      project={project("owner", name)}
      api={api}
      onRenamed={() => {}}
      onDeleted={() => {}}
      defaults={null}
    />
  );
  const view = render(panel("Initial"));
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Project name" });
  view.rerender(panel("Remote name"));
  assert.equal(field.value, "Remote name");

  fireEvent.change(field, { target: { value: "Local draft" } });
  view.rerender(panel("Second remote name"));
  assert.equal(field.value, "Local draft");
  assert.deepEqual(calls, []);

  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await screen.findByText("Name saved.");
  assert.deepEqual(calls, ["Local draft"]);
  view.rerender(panel("Third remote name"));
  assert.equal(field.value, "Third remote name");
});

test("a blank or unchanged name is not sent", () => {
  let calls = 0;
  settings(
    project("owner"),
    fakeApi({
      renameProject: async () => {
        calls += 1;
        return notUsed();
      },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  assert.ok(screen.getByText("Enter a different name to save."));
  fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
    target: { value: "   " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  assert.ok(screen.getByText("A Project name is required."));
  assert.equal(calls, 0);
});

for (const [language, unchanged, success] of [
  ["en", "Enter a different name to save.", "Name saved."],
  ["ar", "أدخل اسمًا مختلفًا للحفظ.", "حُفظ الاسم."],
] as const) {
  test(`demo rename uses the committed unchanged outcome in ${language}`, async () => {
    const calls: string[] = [];
    const api = fakeApi({
      subscribe: () => () => {},
      renameProject: async (_id, name) => {
        calls.push(name);
        return { ok: true, data: project("owner", name), unchanged: true };
      },
    });
    const view = render(
      <PreferencesProvider language={language}>
        <ProjectSettingsPanel
          project={project("owner")}
          api={api}
          onRenamed={() => {}}
          onDeleted={() => {}}
          defaults={null}
        />
      </PreferencesProvider>,
    );
    const form = view.container.querySelector("form")!;
    fireEvent.submit(form);
    assert.equal((await within(form).findByRole("alert")).textContent, unchanged);
    assert.deepEqual(calls, ["Launch"]);
    assert.equal(within(form).queryByText(success), null);
  });
}

test("a refused rename shows the API message and keeps the typed name", async () => {
  settings(
    project("editor"),
    fakeApi({
      renameProject: async () => ({ ok: false, status: 403, message: "You cannot rename this." }),
    }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
    target: { value: "New" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await screen.findByText("You cannot rename this.");
  assert.equal(
    (screen.getByRole("textbox", { name: "Project name" }) as HTMLInputElement).value,
    "New",
  );
});

test("a viewer sees the name read-only with no rename or delete action", () => {
  settings(project("viewer"), fakeApi());
  assert.equal(
    screen.getByRole("textbox", { name: "Project name" }).hasAttribute("readonly"),
    true,
  );
  assert.ok(screen.getByText("Viewers can read the name but not change it."));
  assert.equal(screen.queryByRole("button", { name: "Save name" }), null);
  assert.equal(screen.queryByRole("button", { name: "Delete project" }), null);
  assert.equal(screen.queryByText("Danger zone"), null);
});

test("an editor can rename but cannot delete", () => {
  settings(project("editor"), fakeApi());
  assert.ok(screen.getByRole("button", { name: "Save name" }));
  assert.equal(screen.queryByRole("button", { name: "Delete project" }), null);
});

test("the owner deletes only after confirming in a dialog that names the project", async () => {
  const deleted: string[] = [];
  let left = 0;
  settings(
    project("owner", "Cairo at First Light"),
    fakeApi({
      deleteProject: async (id) => {
        deleted.push(id);
        return { ok: true, data: undefined } as ApiResult<void>;
      },
    }),
    () => {
      left += 1;
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
  // The name is bidi-isolated (FSI … PDI) inside the sentence (QA-UIB4-2).
  const dialog = screen.getByRole("dialog", {
    name: "Delete “\u2068Cairo at First Light\u2069”?",
  });
  assert.ok(within(dialog).getByText(/^\u2068Cairo at First Light\u2069 will be removed/));
  assert.equal(deleted.length, 0);

  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(deleted.length, 0);

  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete project" }),
  );
  await waitFor(() => assert.equal(left, 1));
  assert.deepEqual(deleted, [ID]);
});

test("a refused delete keeps the dialog open with the API message", async () => {
  let left = 0;
  settings(
    project("owner"),
    fakeApi({ deleteProject: async () => ({ ok: false, status: 409, message: "Busy." }) }),
    () => {
      left += 1;
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete project" }),
  );
  await screen.findByText("Busy.");
  assert.ok(screen.getByRole("dialog"));
  assert.equal(left, 0);
});

for (const [label, list] of [
  ["an unknown id", async () => ({ ok: true as const, data: [project("owner")] })],
  ["a 403", async () => ({ ok: false as const, status: 403, message: "Forbidden detail" })],
  ["a 404", async () => ({ ok: false as const, status: 404, message: "Missing detail" })],
] as const) {
  test(`${label} shows the same non-disclosing unavailable copy`, async () => {
    render(
      <ProjectScreen
        projectId={OTHER_ID}
        api={fakeApi({ listProjects: list })}
        initialTab="settings"
      />,
    );
    await screen.findByRole("heading", { level: 1, name: "Project is not available" });
    assert.ok(screen.getByText(/does not exist, or you do not have access/));
    assert.equal(screen.queryByText(/detail/), null);
    for (const link of screen.getAllByRole("link", { name: "Back to projects" })) {
      assert.equal(link.getAttribute("href"), "/");
    }
  });
}

test("the project page shows the server-provided role and its settings tab", async () => {
  render(
    <ProjectScreen
      projectId={ID}
      api={fakeApi({ listProjects: async () => ({ ok: true, data: [project("viewer")] }) })}
      initialTab="settings"
    />,
  );
  await screen.findByRole("heading", { level: 1, name: "Launch" });
  assert.equal(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected"), "true");
  assert.equal(
    screen.getByRole("textbox", { name: "Project name" }).hasAttribute("readonly"),
    true,
  );
  // Creative defaults are a demo-only preview in the live workspace.
  assert.ok(screen.getByText("Demo only"));
});
