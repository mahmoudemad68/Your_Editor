import {
  isRenderOutputFailure,
  Timeline,
  type IObjectStorage,
  type JobStatus,
  type LoudnessTarget,
  type ProjectId,
  type ProjectRepository,
  type RenderOutputFailure,
  type RenderProfile,
  type UserId,
} from "@editagent/domain";
import { TimelineConflict, TimelineEditor } from "./timeline-editor.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import {
  ContactSheetManifestV1Schema,
  contactSheetKeys,
  MAX_CONTACT_SHEET_MANIFEST_BYTES,
  RenderValidationV1Schema,
  type ContactSheetsResponse,
} from "@editagent/schemas";

export interface TimelineRenderSnapshot {
  readonly jobId: string;
  readonly status: JobStatus;
  readonly attempt: number;
  readonly updatedAt: string;
  /** Null for renders admitted before profiles existed. */
  readonly profile: RenderProfile | null;
  /** The timeline version this render was made from; compare with the editor's `stateSha256`. */
  readonly stateSha256: string;
  /** Set only on a failed render. Closed codes; worker messages are never exposed. */
  readonly failureReason: RenderOutputFailure | "render_failed" | null;
}
/** The stored reason may be an internal message, and a retrying job already has one. */
export function publicFailureReason(
  status: JobStatus,
  stored: string | null,
): TimelineRenderSnapshot["failureReason"] {
  if (status !== "Failed") return null;
  return isRenderOutputFailure(stored) ? stored : "render_failed";
}
export interface TimelineRenderJobs {
  enqueue(
    actor: UserId,
    timeline: Timeline,
    requestId: string,
    profile: RenderProfile,
    loudness?: LoudnessTarget,
  ): Promise<TimelineRenderSnapshot>;
  read(
    project: ProjectId,
    id: string,
  ): Promise<{
    job: TimelineRenderSnapshot;
    outputKey: string | null;
    validation?: unknown;
  } | null>;
  cancel(actor: UserId, project: ProjectId, id: string): Promise<void>;
}
export class RenderUnavailable extends Error {
  constructor() {
    super("Rendering is not configured. Contact the project operator.");
  }
}
const NO_SHEETS = {
  export_not_completed: "This export is not completed, so it has no contact sheets yet.",
  contact_sheets_unavailable:
    "This export has no contact sheets. They are made just after an export completes, and some exports never get them.",
} as const;
export type ContactSheetsConflictCode = keyof typeof NO_SHEETS;
/** A 409 with a closed code, so that a client does not take missing sheets for a changed timeline. */
export class ContactSheetsConflict extends Error {
  constructor(readonly code: ContactSheetsConflictCode) {
    super(NO_SHEETS[code]);
  }
}

/** Export authorization surrounds durable Job reads and short-lived object signing. */
export class TimelineExports {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly editor: TimelineEditor,
    private readonly jobs: TimelineRenderJobs,
    private readonly objects: IObjectStorage,
    private readonly signDownload: (key: string, ttl: number) => Promise<{ url: string }>,
  ) {}

  private async access(actor: UserId, project: ProjectId, write: boolean) {
    const loaded = await this.projects.findById(project);
    const role = loaded?.project.roleOf(actor);
    if (!loaded?.project.isListed() || !role) throw new ProjectNotFoundError();
    if (write && role !== "owner" && role !== "editor")
      throw new ProjectForbiddenError("Only an Owner or Editor can render or cancel exports.");
  }

  async start(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    expectedSha256: string,
    requestId: string,
    profile: RenderProfile = "final",
    /** Without a target the export keeps the levels of the timeline. */
    loudness?: LoudnessTarget,
  ) {
    await this.access(actor, project, true);
    const stored = await this.editor.read(actor, project, timeline);
    if (stored.stateSha256 !== expectedSha256) throw new TimelineConflict();
    return this.jobs.enqueue(
      actor,
      Timeline.restore(stored.timeline),
      requestId,
      profile,
      loudness,
    );
  }

  async read(actor: UserId, project: ProjectId, id: string) {
    await this.access(actor, project, false);
    const result = await this.jobs.read(project, id);
    await this.access(actor, project, false);
    if (!result) throw new ProjectNotFoundError();
    return result.job;
  }

  async cancel(actor: UserId, project: ProjectId, id: string) {
    await this.access(actor, project, true);
    if (!(await this.jobs.read(project, id))) throw new ProjectNotFoundError();
    await this.jobs.cancel(actor, project, id);
    return this.read(actor, project, id);
  }
  async validation(actor: UserId, project: ProjectId, id: string) {
    await this.access(actor, project, false);
    const result = await this.jobs.read(project, id);
    await this.access(actor, project, false);
    if (!result) throw new ProjectNotFoundError();
    const parsed = RenderValidationV1Schema.safeParse(result.validation);
    if (result.job.status !== "Completed" || !parsed.success || parsed.data.jobId !== id)
      throw new TimelineConflict();
    return parsed.data;
  }

  async download(actor: UserId, project: ProjectId, id: string) {
    await this.access(actor, project, false);
    const result = await this.jobs.read(project, id);
    if (!result) throw new ProjectNotFoundError();
    if (result.job.status !== "Completed" || !result.outputKey) throw new TimelineConflict();
    const [preview, download] = await Promise.all([
      this.objects.presignGet(result.outputKey, 60),
      this.signDownload(result.outputKey, 60),
    ]);
    await this.access(actor, project, false);
    return { previewUrl: preview.url, downloadUrl: download.url, expiresInSeconds: 60 };
  }

  async contactSheets(
    actor: UserId,
    project: ProjectId,
    id: string,
  ): Promise<ContactSheetsResponse> {
    await this.access(actor, project, false);
    const result = await this.jobs.read(project, id);
    if (!result) throw new ProjectNotFoundError();
    if (result.job.status !== "Completed" || !result.outputKey)
      throw new ContactSheetsConflict("export_not_completed");
    const keys = contactSheetKeys(result.outputKey),
      found = await this.objects.stat(keys.manifest);
    if (!found || found.byteSize > BigInt(MAX_CONTACT_SHEET_MANIFEST_BYTES))
      throw new ContactSheetsConflict("contact_sheets_unavailable");
    const manifest = ContactSheetManifestV1Schema.parse(
      JSON.parse(Buffer.from(await this.objects.get(keys.manifest)).toString("utf8")),
    );
    if (manifest.jobId !== id) throw new ContactSheetsConflict("contact_sheets_unavailable");
    const { sheets, ...shared } = manifest,
      links = await Promise.all(
        sheets.map((_, index) => this.objects.presignGet(keys.sheet(index), 60)),
      );
    await this.access(actor, project, false);
    return {
      ...shared,
      expiresInSeconds: 60,
      sheets: sheets.map(({ width, height, frames }, index) => ({
        url: links[index]!.url,
        width,
        height,
        frames,
      })),
    };
  }
}
