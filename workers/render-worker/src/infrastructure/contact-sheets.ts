import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { JobEnvelope } from "@editagent/domain";
import {
  JobExecutionUnconfirmedError,
  type IsolatedHandler,
  type JobSupervisor,
} from "@editagent/job-queue";
import {
  buildContactSheetArgs,
  buildFrameExtractionArgs,
  drawContactSheetLabel,
  FfmpegExecutor,
  type SheetPicture,
} from "@editagent/media-core";
import {
  CONTACT_SHEET_COLUMNS,
  ContactSheetManifestV1Schema,
  contactSheetKeys,
  type ContactSheetManifestV1,
} from "@editagent/schemas";
import { createServiceLogger } from "@editagent/shared";
import { frameLabel, planContactSheets, sheetFrames } from "../application/contact-sheet-plan.js";
import type { RenderArtifact, RenderInput, TimelineInput } from "../application/ports.js";
import { fileSha, workspace, type RenderObjects, type RenderObjectType } from "./storage.js";

/** Samples closer than this share one decode. A seek costs up to one x264 keyframe interval. */
const RUN_GAP_FRAMES = 250;
const RUN_MAX_FRAMES = 1024;
const MAX_SHEET_BYTES = 8388608;
/** The export must never lose its own job time to its contact sheets. */
const LIMIT_MS = 120000;
const RESERVE_MS = 15000;

function decodeRuns(frames: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const frame of frames) {
    const last = runs.at(-1);
    if (last && frame - last.at(-1)! <= RUN_GAP_FRAMES && last.length < RUN_MAX_FRAMES)
      last.push(frame);
    else runs.push([frame]);
  }
  return runs;
}

/** Writes `sheet-<n>.jpg` files into `work` and returns their manifest. */
export async function writeContactSheets(
  render: string,
  input: TimelineInput,
  identity: { readonly jobId: string; readonly renderSha256: string },
  work: string,
  signal: AbortSignal,
): Promise<{ manifest: ContactSheetManifestV1; files: string[] }> {
  const plan = planContactSheets(input),
    ffmpeg = new FfmpegExecutor(1),
    // The caller's signal ends the work; this only bounds one process.
    options = { signal, timeoutMs: LIMIT_MS },
    pictures = new Map<number, Omit<SheetPicture, "label">>();
  for (const [i, run] of decodeRuns(plan.frames.map((f) => f.frame)).entries()) {
    const file = path.join(work, `frames-${i}.mkv`);
    await ffmpeg.execute(
      buildFrameExtractionArgs({
        input: render,
        output: file,
        frames: run,
        frameRate: plan.frameRate,
        cell: plan.cell,
      }),
      options,
    );
    run.forEach((frame, index) => pictures.set(frame, { file, index }));
  }
  const { width, pictureHeight, labelHeight } = plan.cell,
    files: string[] = [],
    sheets: ContactSheetManifestV1["sheets"] = [];
  for (const [i, cells] of sheetFrames(plan.frames).entries()) {
    const labelled: SheetPicture[] = [];
    for (const [cell, { item }] of cells.entries()) {
      const label = path.join(work, `label-${cell}.png`);
      await writeFile(label, drawContactSheetLabel(plan.cell, frameLabel(item)));
      labelled.push({ ...pictures.get(item.frame)!, label });
    }
    const file = path.join(work, `sheet-${i}.jpg`);
    await ffmpeg.execute(
      buildContactSheetArgs({
        pictures: labelled,
        columns: CONTACT_SHEET_COLUMNS,
        cell: plan.cell,
        output: file,
      }),
      options,
    );
    const byteSize = (await stat(file)).size;
    if (byteSize < 1 || byteSize > MAX_SHEET_BYTES) throw new Error("Invalid contact sheet size.");
    files.push(file);
    sheets.push({
      width: width * CONTACT_SHEET_COLUMNS,
      height: (pictureHeight + labelHeight) * Math.ceil(cells.length / CONTACT_SHEET_COLUMNS),
      frames: cells.map(({ item, column, row }) => ({
        ...item,
        reasons: [...item.reasons],
        column,
        row,
      })),
      sha256: await fileSha(file, signal),
      byteSize,
    });
  }
  const manifest = ContactSheetManifestV1Schema.parse({
    schemaVersion: "1.0.0",
    ...identity,
    totalFrames: plan.totalFrames,
    intervalUs: plan.intervalUs,
    cutPoints: plan.cutPoints,
    omittedCutPoints: plan.omittedCutPoints,
    omittedComponents: plan.omittedComponents,
    cell: plan.cell,
    sheets,
  });
  return { manifest, files };
}

type StoredObject = readonly [key: string, type: RenderObjectType];

/**
 * Adds contact sheets (US-420) to a render that is already validated and stored.
 *
 * The sheets help reviewers; the export does not depend on them. When they cannot be made in the
 * time that the job has left, the job still completes and the API has no sheets for it. A
 * cancellation is different: it withdraws the export, so the sheets and the render are removed.
 */
export class ContactSheetSupervisor implements JobSupervisor {
  constructor(
    private readonly objects: Pick<RenderObjects, "stage" | "put" | "remove">,
    private readonly discard: (artifact: RenderArtifact) => Promise<void>,
    /** Builds the supervisor of one render, which reports its finished artifact. */
    private readonly renderer: (
      rendered: (input: RenderInput, artifact: RenderArtifact) => void,
    ) => JobSupervisor,
    private readonly shutdown?: AbortSignal,
    private readonly scratch: typeof workspace = workspace,
  ) {}

  async run(envelope: JobEnvelope, handler: IsolatedHandler, signal: AbortSignal): Promise<void> {
    const started = Date.now(),
      done: { input: RenderInput; artifact: RenderArtifact }[] = [];
    await this.renderer((input, artifact) => done.push({ input, artifact })).run(
      envelope,
      handler,
      signal,
    );
    const rendered = done[0];
    if (rendered?.input.compositionId !== "TimelineV1") return;
    const { input, artifact } = rendered,
      began = Date.now(),
      left = envelope.timeoutMs - (began - started) - RESERVE_MS,
      logger = createServiceLogger("render-worker"),
      context = { jobId: envelope.jobId, correlationId: input.correlationId },
      stored: StoredObject[] = [];
    try {
      if (left < 1) throw new Error("No job time is left for contact sheets.");
      const limits = [signal, AbortSignal.timeout(Math.min(LIMIT_MS, left))];
      if (this.shutdown) limits.push(this.shutdown);
      await this.publish(envelope.jobId, input, artifact, AbortSignal.any(limits), stored);
      logger.info(
        { ...context, objects: stored.length, wallTimeMs: Date.now() - began },
        "render.contact_sheets.finished",
      );
      if (!signal.aborted) return;
    } catch {
      if (!signal.aborted)
        logger.warn(
          { ...context, errorCode: "render_contact_sheets_failed", wallTimeMs: Date.now() - began },
          "render.contact_sheets.skipped",
        );
    }
    // The manifest is the last object and goes first, so it never names a missing sheet.
    const withdraw = async () => {
      for (const [key, type] of stored.reverse())
        await this.objects.remove(key, artifact.inputSha256, type);
    };
    if (!signal.aborted) return withdraw().catch(() => undefined);
    try {
      await withdraw();
      await this.discard(artifact);
    } catch {
      throw new JobExecutionUnconfirmedError();
    }
    signal.throwIfAborted();
  }

  private async publish(
    jobId: string,
    input: TimelineInput,
    artifact: RenderArtifact,
    signal: AbortSignal,
    stored: StoredObject[],
  ): Promise<void> {
    signal.throwIfAborted();
    const keys = contactSheetKeys(artifact.objectKey),
      scratch = await this.scratch();
    const put = async (key: string, file: string, type: RenderObjectType) => {
      await this.objects.put(key, artifact.inputSha256, file, signal, type);
      stored.push([key, type]);
    };
    try {
      const render = path.join(scratch.work, "render.mp4"),
        manifestFile = path.join(scratch.work, "manifest.json");
      await this.objects.stage(artifact.objectKey, render, artifact, signal);
      const { manifest, files } = await writeContactSheets(
        render,
        input,
        { jobId, renderSha256: artifact.sha256 },
        scratch.work,
        signal,
      );
      for (const [i, file] of files.entries()) await put(keys.sheet(i), file, "image/jpeg");
      await writeFile(manifestFile, JSON.stringify(manifest));
      await put(keys.manifest, manifestFile, "application/json");
    } finally {
      await scratch.close();
    }
  }
}
