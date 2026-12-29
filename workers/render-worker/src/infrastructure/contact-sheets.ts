import { rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildContactSheetArgs,
  buildFrameExtractionArgs,
  drawContactSheetLabel,
  FFprobeMediaProbe,
  FfmpegExecutor,
  planFrameDecodes,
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
import type {
  FinishedRender,
  IFinishedRenders,
  RenderArtifact,
  TimelineInput,
} from "../application/ports.js";
import { fileSha, workspace, type RenderObjects, type RenderObjectType } from "./storage.js";
import { MAX_STAGED_BYTES } from "./verified-assets.js";

const MAX_SHEET_BYTES = 8388608;
/** Other renders wait for the sheets, so their time is limited. */
const LIMIT_MS = 120000;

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
    pictures = new Map<number, Omit<SheetPicture, "label">>(),
    index = await new FFprobeMediaProbe({ timeoutMs: LIMIT_MS }).indexFrames({
      filePath: render,
      signal,
    });
  if (index.length !== plan.totalFrames) throw new Error("The render is not as long as its plan.");
  const decodes = planFrameDecodes(
    index,
    plan.frames.map((f) => f.frame),
  );
  for (const [i, decode] of decodes.entries()) {
    const file = path.join(work, `frames-${i}.mkv`);
    await ffmpeg.execute(
      buildFrameExtractionArgs({
        input: render,
        output: file,
        decode,
        frameRate: plan.frameRate,
        cell: plan.cell,
      }),
      options,
    );
    decode.frames.forEach((frame, index) => pictures.set(frame, { file, index }));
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
interface Pending {
  readonly render: FinishedRender;
  readonly input: TimelineInput;
  readonly scratch: Awaited<ReturnType<typeof workspace>>;
}

/**
 * Makes the contact sheets (US-420) of a finished export.
 *
 * The export never depends on them. `keep` only takes over the file that the renderer wrote, and
 * the sheets are made in `finish`, after the job is committed as Completed. Whatever happens there,
 * even the end of this process, the export stays Completed and the API has no sheets for it.
 *
 * The file is moved, not copied: /render-work is memory, and a copy would count against the
 * coordinator's own limit. What `finish` writes there does not grow with the size of the render.
 */
export class ContactSheets implements IFinishedRenders {
  private pending: Pending | null = null;
  constructor(
    private readonly objects: Pick<RenderObjects, "put" | "remove">,
    private readonly shutdown?: AbortSignal,
    private readonly scratch: typeof workspace = workspace,
  ) {}

  /** Never fails: it runs inside the export. */
  async keep(render: FinishedRender): Promise<void> {
    const { input, artifact } = render;
    if (input.compositionId !== "TimelineV1") return;
    try {
      await this.drop();
      if (artifact.byteSize > MAX_STAGED_BYTES)
        return this.skipped(render, "render_contact_sheets_too_large");
      const scratch = await this.scratch();
      this.pending = { render, input, scratch };
      await rename(render.file, path.join(scratch.work, "render.mp4"));
    } catch {
      this.skipped(render, "render_contact_sheets_failed");
      await this.drop().catch(() => undefined);
    }
  }

  /**
   * Call it after every job. It makes the sheets of the kept render when its job is committed as
   * completed, and always releases the file. It never fails.
   */
  async finish(completed: (jobId: string) => Promise<boolean>): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    const { render, input, scratch } = pending,
      began = Date.now(),
      limits = [AbortSignal.timeout(LIMIT_MS), ...(this.shutdown ? [this.shutdown] : [])],
      stored: StoredObject[] = [];
    try {
      if (!(await completed(render.jobId))) return;
      await this.publish(render, input, scratch.work, AbortSignal.any(limits), stored);
      createServiceLogger("render-worker").info(
        {
          jobId: render.jobId,
          correlationId: input.correlationId,
          objects: stored.length,
          wallTimeMs: Date.now() - began,
        },
        "render.contact_sheets.finished",
      );
    } catch {
      this.skipped(render, "render_contact_sheets_failed", Date.now() - began);
      await this.withdraw(stored, render.artifact).catch(() => undefined);
    } finally {
      await this.drop().catch(() => undefined);
    }
  }

  private async drop(): Promise<void> {
    const pending = this.pending;
    this.pending = null;
    await pending?.scratch.close();
  }

  private skipped({ jobId, input }: FinishedRender, errorCode: string, wallTimeMs = 0): void {
    createServiceLogger("render-worker").warn(
      { jobId, correlationId: input.correlationId, errorCode, wallTimeMs },
      "render.contact_sheets.skipped",
    );
  }

  /** The manifest is the last object and goes first, so it never names a missing sheet. */
  private async withdraw(stored: StoredObject[], artifact: RenderArtifact): Promise<void> {
    for (const [key, type] of stored.reverse())
      await this.objects.remove(key, artifact.inputSha256, type);
  }

  private async publish(
    { jobId, artifact }: FinishedRender,
    input: TimelineInput,
    work: string,
    signal: AbortSignal,
    stored: StoredObject[],
  ): Promise<void> {
    signal.throwIfAborted();
    const keys = contactSheetKeys(artifact.objectKey),
      manifestFile = path.join(work, "manifest.json");
    const put = async (key: string, file: string, type: RenderObjectType) => {
      await this.objects.put(key, artifact.inputSha256, file, signal, type);
      stored.push([key, type]);
    };
    const { manifest, files } = await writeContactSheets(
      path.join(work, "render.mp4"),
      input,
      { jobId, renderSha256: artifact.sha256 },
      work,
      signal,
    );
    for (const [i, file] of files.entries()) await put(keys.sheet(i), file, "image/jpeg");
    await writeFile(manifestFile, JSON.stringify(manifest));
    await put(keys.manifest, manifestFile, "application/json");
  }
}
