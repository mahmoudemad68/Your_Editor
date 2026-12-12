import { notFound, success } from "../../contracts/capability-outcome";
import type { DemoMediaPort } from "../../contracts/media-workspace-port";
import type { DemoFixture } from "./fixtures";
import { demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

type Sample = DemoFixture["media"][number];
const STATE = "media-library";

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

export function createDemoMediaState(runtime: DemoRuntime, fixture: DemoFixture) {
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
  const selection = runtime.readState(STATE, isSelection) ?? { added: false, removed: [] };
  const list = () =>
    (selection.added ? [...sources, sample] : sources).filter(
      (entry) => !selection.removed.includes(entry.library.id),
    );
  const find = (projectId: string, mediaId: string) =>
    projectId === fixture.project.id
      ? list().find((entry) => entry.library.id === mediaId)
      : undefined;

  const port: DemoMediaPort = {
    addSample: (projectId, options) =>
      demoStep(runtime, "media.addSample", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        if (find(projectId, id)) return success({ id, status: "already-present" });
        selection.added = true;
        selection.removed = selection.removed.filter((removed) => removed !== id);
        runtime.writeState(STATE, selection);
        return success({ id, status: "added" });
      }),
    removeSample: (projectId, mediaId, options) =>
      demoStep(runtime, "media.removeSample", options?.signal, () => {
        if (!find(projectId, mediaId)) return notFound();
        selection.removed.push(mediaId);
        runtime.writeState(STATE, selection);
        return success(undefined);
      }),
  };
  return { list, find, port };
}

export type DemoMediaState = ReturnType<typeof createDemoMediaState>;
