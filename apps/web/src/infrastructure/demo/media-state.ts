import {
  cancelled,
  notFound,
  success,
  type CapabilityOutcome,
} from "../../contracts/capability-outcome";
import type { DemoMediaPort } from "../../contracts/media-workspace-port";
import type { DemoDatabase } from "./demo-database";
import type { DemoFixture } from "./fixtures";
import {
  mediaSelectionState,
  EMPTY_MEDIA_SELECTION,
  type MediaSelection,
} from "./media-selection-store";
import { demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

type Sample = DemoFixture["media"][number];
const failure = {
  kind: "error",
  message: "The demo media change could not be saved.",
  retryable: true,
} as const;

export function createDemoMediaState(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  database: DemoDatabase,
) {
  const original = fixture.media[0]!;
  const id = `${original.library.id}_sample`;
  const filename = "sample-close-up.mp4";
  const sample: Sample = {
    library: { ...original.library, id, displayFilename: filename },
    details: { ...original.details, id, displayFilename: filename },
  };
  const rehearsal = (
    key: string,
    name: string,
    stage: "queued" | "probing" | "transcribing",
  ): Sample => {
    const rehearsalId = `${original.library.id}_${key}`;
    const pending = stage !== "transcribing";
    return {
      library: {
        ...original.library,
        id: rehearsalId,
        displayFilename: name,
        duration: pending ? null : "34000000",
        inspectionStatus: pending ? "pending" : "completed",
        validationStatus: pending ? "pending" : "validated",
        ...(stage === "queued" ? {} : { demoStage: stage }),
      },
      details: {
        ...original.details,
        id: rehearsalId,
        displayFilename: name,
        inspectionStatus: pending ? "pending" : "completed",
        validationStatus: pending ? "pending" : "validated",
        duration: pending ? null : "34000000",
        ...(pending
          ? {
              container: null,
              videoCodec: null,
              audioCodec: null,
              width: null,
              height: null,
              displayWidth: null,
              displayHeight: null,
              rotation: null,
              frameRateNumerator: null,
              frameRateDenominator: null,
              frameRateMode: null,
              colorSpace: null,
              audioChannels: null,
              sampleRate: null,
              streams: null,
            }
          : {}),
      },
    };
  };
  const sources =
    fixture.scenarioId === "mixed-language"
      ? [
          ...fixture.media,
          rehearsal("queued", "sample-street-interview.mp4", "queued"),
          rehearsal("probing", "sample-market-walk.mov", "probing"),
          rehearsal("transcribing", "sample-market-ambience.webm", "transcribing"),
        ]
      : fixture.media;
  const lifetime = new AbortController();
  const listeners = new Set<() => void>();
  let selection = EMPTY_MEDIA_SELECTION;
  const list = (current = selection) =>
    (current.added ? [...sources, sample] : sources).filter(
      (entry) => !current.removed.includes(entry.library.id),
    );
  const find = (projectId: string, mediaId: string, current = selection) =>
    projectId === fixture.project.id
      ? list(current).find((entry) => entry.library.id === mediaId)
      : undefined;

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A subscriber cannot change the outcome of a committed transaction.
      }
    }
  }

  async function readSelection() {
    try {
      const { state: latest } = await database.update(mediaSelectionState, () => ({
        value: undefined,
      }));
      if (lifetime.signal.aborted) return false;
      const changed =
        latest.added !== selection.added ||
        latest.removed.length !== selection.removed.length ||
        latest.removed.some((id, index) => selection.removed[index] !== id);
      selection = latest;
      return changed;
    } catch {
      // Keep the last committed view (or the fixture). Mutations report their own failures.
      return false;
    }
  }

  async function refresh() {
    if (await readSelection()) notify();
  }

  const stop = database.subscribe(mediaSelectionState.name, () => void refresh());
  const ready = refresh();
  runtime.onDispose(() => {
    lifetime.abort();
    stop();
    listeners.clear();
  });

  async function updateSelection<T>(
    signal: AbortSignal | undefined,
    decide: (latest: MediaSelection) => { value: CapabilityOutcome<T>; next?: MediaSelection },
  ): Promise<CapabilityOutcome<T>> {
    const request = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    try {
      const result = await database.update(mediaSelectionState, decide, request);
      selection = result.state;
      return result.value;
    } catch {
      if (!lifetime.signal.aborted) await readSelection();
      return request.aborted ? cancelled() : failure;
    } finally {
      notify();
    }
  }

  const port: DemoMediaPort = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async resetSelection() {
      try {
        await database.reset();
        selection = EMPTY_MEDIA_SELECTION;
        return success(undefined);
      } catch {
        if (!lifetime.signal.aborted) await readSelection();
        return lifetime.signal.aborted ? cancelled() : failure;
      } finally {
        notify();
      }
    },
    addSample: (projectId, options) =>
      demoStep(runtime, "media.addSample", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        return updateSelection<{ id: string; status: "added" | "already-present" }>(
          options?.signal,
          (latest) => {
            if (find(projectId, id, latest))
              return { value: success({ id, status: "already-present" }) };
            return {
              value: success({ id, status: "added" }),
              next: { added: true, removed: latest.removed.filter((removed) => removed !== id) },
            };
          },
        );
      }),
    removeSample: (projectId, mediaId, options) =>
      demoStep(runtime, "media.removeSample", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        return updateSelection(options?.signal, (latest) => {
          if (!find(projectId, mediaId, latest)) return { value: notFound() };
          return {
            value: success(undefined),
            next: { ...latest, removed: [...latest.removed, mediaId] },
          };
        });
      }),
  };
  return { list, find, ready, port };
}

export type DemoMediaState = ReturnType<typeof createDemoMediaState>;
