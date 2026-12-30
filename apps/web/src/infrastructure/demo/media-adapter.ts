import type { DemoMediaState } from "./media-state";
import type { DerivationJob, InspectionJob, JobEventStream, MediaJobApi } from "../../job-contract";
import type { LibraryItem, MediaLibraryApi, MediaPreview } from "../../media-library-contract";
import type { ApiResult } from "../../project-contract";
import type { DemoFixture } from "./fixtures";
import { cancelledApiResult, copy, notFoundApiResult, scriptedApiResult } from "./outcomes";
import type { DemoRuntime } from "./runtime";

/** Sample media library. No preview media ships with the demo, so previews are unavailable. */
export function createDemoMediaAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  media: DemoMediaState,
): MediaLibraryApi {
  const owns = (projectId: string) => projectId === fixture.project.id;
  async function step<T>(
    operation: string,
    signal: AbortSignal | undefined,
    produce: () => ApiResult<T>,
  ): Promise<ApiResult<T>> {
    if (!(await runtime.wait(signal))) return cancelledApiResult();
    await media.ready;
    if (runtime.disposed || signal?.aborted) return cancelledApiResult();
    return scriptedApiResult<T>(runtime.outcome(operation)) ?? produce();
  }
  return {
    listMedia: (projectId, options) =>
      step<readonly LibraryItem[]>("media.list", options?.signal, () =>
        owns(projectId)
          ? { ok: true, data: media.list().map((item) => copy(item.library)) }
          : notFoundApiResult(),
      ),
    getMediaPreview: (projectId, mediaId, options) =>
      step<MediaPreview>("media.preview", options?.signal, () =>
        owns(projectId) && media.find(projectId, mediaId)
          ? {
              ok: true,
              data: {
                expiresInSeconds: 0,
                frameRate: null,
                image: { available: false, url: null },
                proxy: { available: false, url: null },
                poster: { available: false, url: null },
                sprite: { available: false, url: null, layout: null },
              },
            }
          : notFoundApiResult(),
      ),
    // The sample media has no sound of its own.
    getSpeechSlice: (_projectId, _mediaId, _range, options) =>
      step("media.speech", options?.signal, () => notFoundApiResult()),
  };
}

function abortError(): Error {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** The demo runs no media jobs: sample media is already inspected. */
export function createDemoJobStatusAdapter(runtime: DemoRuntime): MediaJobApi {
  return {
    async snapshot(_projectId, _mediaId, signal): Promise<InspectionJob | null> {
      if (!(await runtime.wait(signal))) throw abortError();
      return null;
    },
    async retry(_projectId, _mediaId, signal): Promise<InspectionJob> {
      if (!(await runtime.wait(signal))) throw abortError();
      throw new Error("The demo does not run inspection jobs.");
    },
    async derivation(_projectId, _mediaId, signal): Promise<DerivationJob | null> {
      if (!(await runtime.wait(signal))) throw abortError();
      return null;
    },
    async retryDerivation(_projectId, _mediaId, signal): Promise<DerivationJob> {
      if (!(await runtime.wait(signal))) throw abortError();
      throw new Error("The demo does not prepare previews.");
    },
  };
}

export type DemoJobEvent = Parameters<Parameters<JobEventStream["subscribe"]>[1]["event"]>[0];

/** Project-scoped event stream with no network connection. */
export function createDemoJobEventStream(runtime: DemoRuntime): JobEventStream & {
  readonly listenerCount: number;
  publish(event: DemoJobEvent): void;
} {
  const listeners = new Set<{
    projectId: string;
    listener: Parameters<JobEventStream["subscribe"]>[1];
  }>();
  runtime.onDispose(() => listeners.clear());
  return {
    get listenerCount() {
      return listeners.size;
    },
    subscribe(projectId, listener) {
      if (runtime.disposed) return () => undefined;
      const entry = { projectId, listener };
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    publish(event) {
      if (!runtime.disposed) {
        for (const entry of listeners) {
          if (entry.projectId === event.projectId) entry.listener.event(event);
        }
      }
    },
  };
}
