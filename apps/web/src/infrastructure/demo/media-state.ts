import {
  cancelled,
  notFound,
  success,
  type CapabilityOutcome,
} from "../../contracts/capability-outcome";
import type { DemoMediaPort } from "../../contracts/media-workspace-port";
import type { DemoFixture } from "./fixtures";
import { demoStep } from "./outcomes";
import type { DemoRuntime, DemoStorage } from "./runtime";

type Sample = DemoFixture["media"][number];
const STATE = "media-library";

export interface DemoMediaLocks {
  request<T>(name: string, options: LockOptions, callback: () => T): Promise<Awaited<T>>;
}

interface Selection {
  added: boolean;
  removed: string[];
}

function isSelection(value: unknown): value is Selection {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<Selection>;
  return (
    typeof record.added === "boolean" &&
    Array.isArray(record.removed) &&
    record.removed.every((id: unknown) => typeof id === "string")
  );
}

export function createDemoMediaState(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  storage: DemoStorage | null,
  locks?: DemoMediaLocks | null,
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
  const key = runtime.storageKey(STATE);
  let selection = runtime.readState(STATE, isSelection) ?? { added: false, removed: [] };
  const lifetime = new AbortController();
  runtime.onDispose(() => lifetime.abort());
  const list = () =>
    (selection.added ? [...sources, sample] : sources).filter(
      (entry) => !selection.removed.includes(entry.library.id),
    );
  const find = (projectId: string, mediaId: string) =>
    projectId === fixture.project.id
      ? list().find((entry) => entry.library.id === mediaId)
      : undefined;

  async function updateSelection<T>(
    signal: AbortSignal | undefined,
    update: (save: (next: Selection) => void) => CapabilityOutcome<T>,
  ): Promise<CapabilityOutcome<T>> {
    if (lifetime.signal.aborted || signal?.aborted) return cancelled();
    const request = new AbortController();
    const abort = () => request.abort();
    lifetime.signal.addEventListener("abort", abort, { signal: request.signal });
    signal?.addEventListener("abort", abort, { signal: request.signal });
    const failure: CapabilityOutcome<T> = {
      kind: "error",
      message: "The demo media change could not be saved.",
      retryable: true,
    };
    try {
      const manager = locks === undefined ? globalThis.navigator?.locks : locks;
      if (!storage || !manager?.request) return failure;
      // Keep the read, decision and write in a single exclusive lock across tabs.
      return await manager.request(key, { mode: "exclusive", signal: request.signal }, () => {
        const raw = storage.getItem(key);
        const latest: unknown = raw === null ? { added: false, removed: [] } : JSON.parse(raw);
        if (!isSelection(latest)) return failure;
        selection = latest;
        return update((next) => {
          storage.setItem(key, JSON.stringify(next));
          selection = next;
        });
      });
    } catch {
      return request.signal.aborted ? cancelled() : failure;
    } finally {
      request.abort();
    }
  }

  const port: DemoMediaPort = {
    addSample: (projectId, options) =>
      demoStep(runtime, "media.addSample", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        return updateSelection<{ id: string; status: "added" | "already-present" }>(
          options?.signal,
          (save) => {
            if (find(projectId, id)) return success({ id, status: "already-present" });
            save({ added: true, removed: selection.removed.filter((removed) => removed !== id) });
            return success({ id, status: "added" });
          },
        );
      }),
    removeSample: (projectId, mediaId, options) =>
      demoStep(runtime, "media.removeSample", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        return updateSelection(options?.signal, (save) => {
          if (!find(projectId, mediaId)) return notFound();
          save({ ...selection, removed: [...selection.removed, mediaId] });
          return success(undefined);
        });
      }),
  };
  return { list, find, port };
}

export type DemoMediaState = ReturnType<typeof createDemoMediaState>;
