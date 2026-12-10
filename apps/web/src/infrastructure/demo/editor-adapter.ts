import type { EditorApi, EditorTimeline } from "../../editor-contract";
import type { ApiResult } from "../../project-contract";
import type { DemoFixture } from "./fixtures";
import { cancelledApiResult, notFoundApiResult, scriptedApiResult } from "./outcomes";
import type { DemoRuntime } from "./runtime";
import type { DemoExportSimulator } from "./export-adapter";
import type { DemoTimelineState } from "./timeline-state";

/**
 * True when the requested edit is exactly the one the fixture's prepared after-state shows: a
 * trim of a clip to its prepared timeline range. Any other edit (including every split) has no
 * prepared result, so the demo refuses it instead of showing an unrelated state.
 */
function matchesPrepared(
  prepared: EditorTimeline | null,
  operation: "trim" | "split",
  body: Record<string, string>,
): boolean {
  if (!prepared || operation !== "trim") return false;
  const clip = prepared.timeline.tracks
    .flatMap((track) => track.clips)
    .find((item) => item.id === body.clipId);
  if (!clip) return false;
  const start = BigInt(clip.timelineStartUs);
  const end = start + BigInt(clip.outPoint) - BigInt(clip.inPoint);
  return body.startUs === String(start) && body.endUs === String(end);
}

export function createDemoEditorAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  timelines: DemoTimelineState,
  exports: DemoExportSimulator,
): EditorApi {
  const owns = (project: string) => project === fixture.project.id;
  async function step<T>(
    operation: string,
    signal: AbortSignal,
    produce: () => ApiResult<T> | Promise<ApiResult<T>>,
  ): Promise<ApiResult<T>> {
    if (!(await runtime.wait(signal))) return cancelledApiResult();
    return scriptedApiResult<T>(runtime.outcome(operation)) ?? produce();
  }
  const read = (project: string, id: string): ApiResult<EditorTimeline> => {
    const current = owns(project) ? timelines.current(id) : null;
    return current ? { ok: true, data: current } : notFoundApiResult();
  };
  return {
    create: (project, media, signal) =>
      step("editor.create", signal, () =>
        owns(project) && fixture.media.some((item) => item.details.id === media)
          ? read(project, fixture.timeline.timeline.id)
          : notFoundApiResult(),
      ),
    read: (project, id, signal) => step("editor.read", signal, () => read(project, id)),
    edit: (project, id, operation, body, signal) =>
      step("editor.edit", signal, () => {
        const current = read(project, id);
        if (!current.ok) return current;
        if (body.stateSha256 !== undefined && body.stateSha256 !== current.data.stateSha256)
          return {
            ok: false,
            status: 409,
            message: "Simulated conflict: the sample timeline changed. Reload to review it.",
          };
        if (!matchesPrepared(fixture.editedTimeline, operation, body) || !timelines.applyPrepared())
          return {
            ok: false,
            status: 422,
            message: "The demo has no prepared result for this edit, so it was not applied.",
          };
        return read(project, id);
      }),
    render: async (project, id, hash, requestId, signal) => {
      const outcome = await exports.start(
        project,
        { timelineId: id, stateSha256: hash, requestId },
        signal,
      );
      return exports.toApiResult(outcome);
    },
    job: async (project, id, signal) =>
      exports.toApiResult(await exports.read(project, id, signal)),
    cancel: async (project, id, signal) =>
      exports.toApiResult(await exports.cancel(project, id, signal)),
    download: async () => ({
      ok: false,
      status: 409,
      message: "The demo has no rendered file to download. Use the sample result instead.",
    }),
  };
}
