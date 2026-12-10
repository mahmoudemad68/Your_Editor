import type { ApiResult, ProjectApi, ProjectRecord } from "../../project-contract";
import type { DemoFixture } from "./fixtures";
import { cancelledApiResult, copy, notFoundApiResult, scriptedApiResult } from "./outcomes";
import type { DemoRuntime } from "./runtime";

const STATE = "projects";

function isProjectList(value: unknown): value is ProjectRecord[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as ProjectRecord).id === "string" &&
        (item as ProjectRecord).id.startsWith("demo_project_") &&
        typeof (item as ProjectRecord).name === "string",
    )
  );
}

/**
 * Demo projects: the scenario's sample project plus any sample projects created in this browser.
 * Real files are never uploaded; upload calls return an explicit refusal.
 */
export function createDemoProjectAdapter(runtime: DemoRuntime, fixture: DemoFixture): ProjectApi {
  let projects: ProjectRecord[] = runtime.readState(STATE, isProjectList) ?? [
    copy(fixture.project),
  ];
  const save = () => runtime.writeState(STATE, projects);
  const find = (id: string) => projects.find((project) => project.id === id);

  async function step<T>(
    operation: string,
    signal: AbortSignal | undefined,
    produce: () => ApiResult<T>,
  ): Promise<ApiResult<T>> {
    if (!(await runtime.wait(signal))) return cancelledApiResult();
    return scriptedApiResult<T>(runtime.outcome(operation)) ?? produce();
  }

  return {
    listProjects: () =>
      step("projects.list", undefined, () => ({ ok: true, data: copy(projects) })),
    createProject: (name) =>
      step("projects.create", undefined, () => {
        const trimmed = name.trim();
        if (trimmed.length === 0 || trimmed.length > 120)
          return { ok: false, status: 400, message: "Enter a project name of 1–120 characters." };
        const project: ProjectRecord = {
          id: runtime.nextId("project"),
          name: trimmed,
          role: "owner",
          createdAt: fixture.project.createdAt,
          updatedAt: fixture.project.updatedAt,
        };
        projects = [...projects, project];
        save();
        return { ok: true, data: copy(project) };
      }),
    renameProject: (projectId, name) =>
      step("projects.rename", undefined, () => {
        const project = find(projectId);
        if (!project) return notFoundApiResult();
        const trimmed = name.trim();
        if (trimmed.length === 0 || trimmed.length > 120)
          return { ok: false, status: 400, message: "Enter a project name of 1–120 characters." };
        const renamed = { ...project, name: trimmed };
        projects = projects.map((item) => (item.id === projectId ? renamed : item));
        save();
        return { ok: true, data: copy(renamed) };
      }),
    deleteProject: (projectId) =>
      step("projects.delete", undefined, () => {
        if (!find(projectId)) return notFoundApiResult();
        projects = projects.filter((item) => item.id !== projectId);
        save();
        return { ok: true, data: undefined };
      }),
    beginUpload: (_projectId, _body, options) =>
      step("uploads.begin", options?.signal, () => ({
        ok: false,
        status: 501,
        message: "The demo does not upload files. Its sample media is already in the project.",
      })),
    completeUpload: (_projectId, _body, options) =>
      step("uploads.complete", options?.signal, () => ({
        ok: false,
        status: 501,
        message: "The demo does not upload files. Its sample media is already in the project.",
      })),
    getMediaDetails: (projectId, mediaAssetId, options) =>
      step("media.details", options?.signal, () => {
        const item = fixture.media.find(
          (media) => media.details.id === mediaAssetId && media.details.projectId === projectId,
        );
        return item ? { ok: true, data: copy(item.details) } : notFoundApiResult();
      }),
  };
}

/** Clears the persisted sample project list (reset to the fixture). */
export const DEMO_PROJECT_STATE_KEYS = [STATE] as const;
