import { isDemoId } from "../../contracts/identifiers";
import type { DemoDatabase } from "./demo-database";
import type { DemoMediaState } from "./media-state";
import type {
  ApiResult,
  ProjectApi,
  ProjectRecord,
  ProjectRenameResult,
} from "../../project-contract";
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
        isDemoId((item as ProjectRecord).id) &&
        (item as ProjectRecord).id.startsWith("demo_project_") &&
        typeof (item as ProjectRecord).name === "string" &&
        ["owner", "editor", "viewer"].includes((item as ProjectRecord).role) &&
        /^\d+$/.test((item as ProjectRecord).createdAt) &&
        /^\d+$/.test((item as ProjectRecord).updatedAt),
    )
  );
}

function repairProjectIds(projects: ProjectRecord[], allocate: () => string): ProjectRecord[] {
  const reserved = new Set(projects.map(({ id }) => id));
  const seen = new Set<string>();
  return projects.map((project) => {
    if (!seen.has(project.id)) {
      seen.add(project.id);
      return project;
    }
    let id = allocate();
    while (reserved.has(id)) id = allocate();
    return { ...project, id };
  });
}

/**
 * Demo projects: the scenario's sample project plus any sample projects created in this browser.
 * Real files are never uploaded; upload calls return an explicit refusal.
 */
export function createDemoProjectAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  media: DemoMediaState,
  database: DemoDatabase,
): ProjectApi {
  const state = {
    store: STATE,
    name: STATE,
    fallback: [copy(fixture.project)] as ProjectRecord[],
    accepts: isProjectList,
    migrate: repairProjectIds,
  } as const;

  async function step<T>(
    operation: string,
    signal: AbortSignal | undefined,
    produce: () => ApiResult<T> | Promise<ApiResult<T>>,
  ): Promise<ApiResult<T>> {
    if (!(await runtime.wait(signal))) return cancelledApiResult();
    return scriptedApiResult<T>(runtime.outcome(operation)) ?? produce();
  }

  async function update<T>(
    decide: (
      latest: ProjectRecord[],
      allocate: () => string,
    ) => {
      value: ApiResult<T>;
      next?: ProjectRecord[];
    },
  ): Promise<ApiResult<T>> {
    try {
      return (await database.update(state, decide)).value;
    } catch {
      return { ok: false, status: 503, message: "Sample projects could not be saved or loaded." };
    }
  }

  return {
    subscribe: (listener) => database.subscribe(STATE, listener),
    listProjects: () =>
      step("projects.list", undefined, () =>
        update((latest) => ({ value: { ok: true, data: copy(latest) } })),
      ),
    createProject: (name) =>
      step("projects.create", undefined, () =>
        update((latest, allocate) => {
          const trimmed = name.trim();
          if (trimmed.length === 0 || trimmed.length > 120)
            return {
              value: {
                ok: false,
                status: 400,
                message: "Enter a project name of 1–120 characters.",
              },
            };
          let id = allocate();
          while (latest.some((project) => project.id === id)) id = allocate();
          const project: ProjectRecord = {
            id,
            name: trimmed,
            role: "owner",
            createdAt: fixture.project.createdAt,
            updatedAt: fixture.project.updatedAt,
          };
          return { value: { ok: true, data: copy(project) }, next: [...latest, project] };
        }),
      ),
    renameProject: (projectId, name) =>
      step("projects.rename", undefined, () =>
        update((latest) => {
          const project = latest.find((item) => item.id === projectId);
          if (!project) return { value: notFoundApiResult() };
          const trimmed = name.trim();
          if (trimmed.length === 0 || trimmed.length > 120)
            return {
              value: {
                ok: false,
                status: 400,
                message: "Enter a project name of 1–120 characters.",
              },
            };
          if (project.name === trimmed) {
            return {
              value: {
                ok: true,
                data: copy(project),
                unchanged: true,
              } satisfies ProjectRenameResult,
            };
          }
          const renamed = { ...project, name: trimmed };
          return {
            value: { ok: true, data: copy(renamed) },
            next: latest.map((item) => (item.id === projectId ? renamed : item)),
          };
        }),
      ),
    deleteProject: (projectId) =>
      step("projects.delete", undefined, () =>
        update((latest) => {
          if (!latest.some((item) => item.id === projectId)) return { value: notFoundApiResult() };
          return {
            value: { ok: true, data: undefined },
            next: latest.filter((item) => item.id !== projectId),
          };
        }),
      ),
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
        const item = media.find(projectId, mediaAssetId);
        return item ? { ok: true, data: copy(item.details) } : notFoundApiResult();
      }),
  };
}
