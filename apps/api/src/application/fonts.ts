import { createHash } from "node:crypto";
import {
  displayFilename,
  contentSha256,
  Font,
  FontConflict,
  type FontFormat,
  type FontId,
  type FontMetadata,
  fontQuarantineKey,
  type FontRepository,
  type FontSelection,
  fontSelection,
  FontRejected,
  fontStorageKey,
  type FontTag,
  fontTags,
  type FontUploadFormat,
  fontUploadFormat,
  type IObjectStorage,
  type Instant,
  MAX_FONT_UPLOAD_BYTES,
  type ProjectId,
  type ProjectRepository,
  type UserId,
} from "@editagent/domain";
import { type Clock } from "./clock.js";
import { LoginRateLimit } from "./login-rate-limit.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import {
  ObjectStorageUnavailable,
  UploadObjectMismatch,
  UploadObjectMissing,
  UploadPolicyError,
} from "./upload-errors.js";
import { type BeginUploadResult, type UploadDeclaration } from "./uploads.js";

export interface InspectedFont {
  readonly bytes: Uint8Array;
  readonly format: FontFormat;
  readonly metadata: FontMetadata;
}

/** An upload that is read only when its inspection starts. */
export interface FontUpload {
  readonly sha256: string;
  readonly format: FontUploadFormat;
  /** Resolves to the bytes with this digest, or throws. */
  read(): Promise<Uint8Array>;
}

/** Validates hostile bytes and rewrites them. Throws FontRejected for a font it does not accept. */
export interface FontInspector {
  readonly validator: string;
  /** Accounts take turns, and few uploads are read or inspected at once. */
  inspect(upload: FontUpload, account: UserId): Promise<InspectedFont>;
}

/** A single, abortable read of an upload with its declared size and type. */
export interface FontObjectStorage extends IObjectStorage {
  readFontUpload(
    key: string,
    byteSize: number,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | null>;
}

/** A default font every Project can use. Its id is a fixed name, not a UUID. */
export interface DefaultFont {
  readonly id: string;
  readonly format: FontFormat;
  readonly sha256: string;
  readonly byteSize: number;
  readonly metadata: FontMetadata;
  readonly tags: readonly FontTag[];
  readonly arabicFallback: boolean;
}

export interface DefaultFonts {
  list(): readonly DefaultFont[];
  read(font: DefaultFont): Promise<Uint8Array>;
}

export interface FontIdGenerator {
  next(at: Instant): FontId;
}

/**
 * No validation slot was free, or there was no verdict in time. The upload is unchanged and the
 * same request can be repeated after the given time.
 */
export class FontInspectionBusy extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Font validation is busy. Try again shortly.");
    this.name = "FontInspectionBusy";
  }
}

/** The account asked for too many validations. Nothing was read and the upload is unchanged. */
export class FontRateLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Too many font validations. Try again shortly.");
    this.name = "FontRateLimited";
  }
}

/** Of one account in all its Projects. A family of 18 fonts fits twice. */
export const FONT_VALIDATIONS_PER_MINUTE = 40;
/** An unresponsive object store must not hold a validation slot. */
const READ_TIMEOUT_MS = 10_000;

export interface SignedFont {
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly mimeType: string;
  readonly sha256: string;
}

/**
 * The Project font registry. An upload waits under a quarantine key that no method returns a
 * read URL for. Only rewritten, validated bytes get a registry key and a row.
 */
export class FontRegistry {
  private readonly published = new Map<string, Promise<string>>();
  /** Counts in this process only, like the validation slots. */
  private readonly validations = new LoginRateLimit(FONT_VALIDATIONS_PER_MINUTE, 60_000);

  constructor(
    private readonly projects: ProjectRepository,
    private readonly fonts: FontRepository,
    private readonly objects: FontObjectStorage,
    private readonly inspector: FontInspector,
    private readonly defaults: DefaultFonts,
    private readonly ids: FontIdGenerator,
    private readonly clock: Clock,
    private readonly presignTtlSeconds: number,
  ) {}

  async list(
    actor: UserId,
    project: ProjectId,
  ): Promise<{ fonts: readonly Font[]; defaults: readonly DefaultFont[] }> {
    await this.authorize(actor, project, "read");
    return { fonts: await this.fonts.listByProject(project), defaults: this.defaults.list() };
  }

  async begin(
    actor: UserId,
    project: ProjectId,
    input: UploadDeclaration,
  ): Promise<BeginUploadResult> {
    await this.authorize(actor, project, "write");
    const checked = checkFontDeclaration(input);
    const storageKey = fontQuarantineKey(project, checked.sha256);
    const signed = await this.objects.presignPut({
      key: storageKey,
      contentType: checked.mimeType,
      checksumSha256Hex: checked.sha256,
      expiresInSeconds: this.presignTtlSeconds,
      onlyIfAbsent: true,
      byteSize: checked.byteSize,
    });
    return {
      uploadUrl: signed.url,
      storageKey,
      expiresAt: (this.clock.now() + BigInt(this.presignTtlSeconds) * 1000n) as Instant,
      requiredHeaders: signed.requiredHeaders,
    };
  }

  async complete(
    actor: UserId,
    project: ProjectId,
    input: UploadDeclaration & { readonly tags?: readonly string[] },
  ): Promise<Font> {
    await this.authorize(actor, project, "write");
    const checked = checkFontDeclaration(input);
    const tags = policy(() => fontTags(input.tags ?? []));
    // The same source always yields the same font, so a repeated request returns it unchanged.
    const existing = await this.fonts.findBySource(project, checked.sha256);
    if (existing !== null) return existing;

    this.limitValidations(actor);
    const quarantined = fontQuarantineKey(project, checked.sha256);
    let inspected: InspectedFont;
    try {
      inspected = await this.inspector.inspect(
        {
          sha256: checked.sha256,
          format: checked.format,
          read: () => this.readUpload(quarantined, checked),
        },
        actor,
      );
    } catch (error) {
      if (error instanceof FontRejected) await this.discard(quarantined);
      if (error instanceof UploadObjectMissing || error instanceof ObjectStorageUnavailable) {
        // A concurrent request for the same source consumes the upload after it saves the row.
        const registered = await this.fonts.findBySource(project, checked.sha256);
        if (registered !== null) return registered;
      }
      throw error;
    }
    const now = this.clock.now();
    const font = Font.restore({
      ...inspected.metadata,
      id: this.ids.next(now),
      projectId: project,
      displayFilename: checked.filename,
      sourceFormat: checked.format,
      sourceSha256: checked.sha256,
      format: inspected.format,
      contentSha256: sha256(inspected.bytes),
      byteSize: inspected.bytes.byteLength,
      tags,
      validator: this.inspector.validator,
      createdAt: now,
      updatedAt: now,
    });
    await storage(() =>
      this.objects.put(
        fontStorageKey(font.projectId, font.contentSha256, font.format),
        inspected.bytes,
        fontMimeType(font.format),
        font.contentSha256,
      ),
    );
    const stored = await this.saveOnce(font);
    await this.discard(quarantined);
    return stored;
  }

  async tag(actor: UserId, project: ProjectId, id: FontId, tags: readonly string[]): Promise<Font> {
    await this.authorize(actor, project, "write");
    const checked = policy(() => fontTags(tags));
    const font = await this.fonts.find(project, id);
    if (font === null) throw new ProjectNotFoundError();
    const now = this.clock.now();
    const tagged = font.withTags(checked, now > font.updatedAt ? now : font.updatedAt);
    await this.fonts.saveTags(tagged);
    return tagged;
  }

  /** The fonts the AI may use, or null when nobody chose: then it may use every font. */
  async selection(actor: UserId, project: ProjectId): Promise<FontSelection | null> {
    await this.authorize(actor, project, "read");
    return this.fonts.findSelection(project);
  }

  /** Replaces the fonts the AI may use. Every font is a default font or belongs to the Project. */
  async select(
    actor: UserId,
    project: ProjectId,
    fonts: Parameters<typeof fontSelection>[0],
  ): Promise<FontSelection> {
    await this.authorize(actor, project, "write");
    const selection = fontSelection(fonts);
    const known = new Set<string>(
      [...this.defaults.list(), ...(await this.fonts.listByProject(project))].map(({ id }) => id),
    );
    if (selection.some((font) => !known.has(font.fontId))) throw new ProjectNotFoundError();
    await this.fonts.saveSelection(project, selection, this.clock.now());
    return selection;
  }

  /** A temporary read URL for one validated font of this Project, or for a default font. */
  async sign(actor: UserId, project: ProjectId, id: FontId | string): Promise<SignedFont> {
    await this.authorize(actor, project, "read");
    const standard = this.defaults.list().find((font) => font.id === id);
    const font = standard ? null : await this.fonts.find(project, id as FontId);
    if (!standard && font === null) throw new ProjectNotFoundError();
    return storage(async () => {
      const key = standard ? await this.publish(standard) : font!.storageKey;
      return {
        url: (await this.objects.presignGet(key, this.presignTtlSeconds)).url,
        expiresInSeconds: this.presignTtlSeconds,
        mimeType: fontMimeType(standard ? standard.format : font!.format),
        sha256: standard ? standard.sha256 : font!.contentSha256,
      };
    });
  }

  /** Copies a default font to object storage once per process. The key names its content. */
  private publish(font: DefaultFont): Promise<string> {
    const key = `fonts/default/${font.sha256}.${font.format}`;
    let ready = this.published.get(key);
    if (ready === undefined) {
      ready = (async () => {
        if ((await this.objects.stat(key))?.checksumSha256Hex !== font.sha256)
          await this.objects.put(
            key,
            await this.defaults.read(font),
            fontMimeType(font.format),
            font.sha256,
          );
        return key;
      })();
      this.published.set(key, ready);
      ready.catch(() => this.published.delete(key));
    }
    return ready;
  }

  private async authorize(actor: UserId, id: ProjectId, access: "read" | "write"): Promise<void> {
    const loaded = await this.projects.findById(id);
    const role = loaded?.project.isListed() ? loaded.project.roleOf(actor) : null;
    if (role === null) throw new ProjectNotFoundError();
    if (access === "write" && role !== "owner" && role !== "editor")
      throw new ProjectForbiddenError("Only an Owner or Editor can change fonts.");
  }

  private limitValidations(actor: UserId): void {
    const now = Number(this.clock.now());
    if (!this.validations.allow(actor, now))
      throw new FontRateLimited(Math.ceil(this.validations.retryAfterMs(actor, now) / 1000));
  }

  /** Reads and verifies the exact bytes the validator will see. */
  private async readUpload(key: string, declared: CheckedFont): Promise<Uint8Array> {
    let bytes: Uint8Array | null;
    try {
      bytes = await this.objects.readFontUpload(
        key,
        declared.byteSize,
        declared.mimeType,
        AbortSignal.timeout(READ_TIMEOUT_MS),
      );
    } catch (error) {
      if (error instanceof UploadObjectMismatch) throw error;
      throw new ObjectStorageUnavailable();
    }
    if (bytes === null) throw new UploadObjectMissing();
    if (bytes.byteLength !== declared.byteSize || sha256(bytes) !== declared.sha256)
      throw new UploadObjectMismatch();
    return bytes;
  }

  private async saveOnce(font: Font): Promise<Font> {
    try {
      await this.fonts.save(font);
      return font;
    } catch (error) {
      const winner =
        error instanceof FontConflict
          ? await this.fonts.findBySource(font.projectId, font.sourceSha256)
          : null;
      if (winner === null) throw error;
      return winner;
    }
  }

  /** Best effort. A leftover has no row and no read URL. */
  private async discard(key: string): Promise<void> {
    await this.objects.delete(key).catch(() => undefined);
  }
}

interface CheckedFont {
  readonly filename: string;
  readonly mimeType: string;
  readonly format: FontUploadFormat;
  readonly byteSize: number;
  readonly sha256: string;
}

function checkFontDeclaration(input: UploadDeclaration): CheckedFont {
  return policy(() => {
    const byteSize = Number(input.byteSize);
    if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > MAX_FONT_UPLOAD_BYTES)
      throw new UploadPolicyError("Font byte size must be from 1 byte through 8 MiB.");
    return {
      filename: displayFilename(input.filename),
      mimeType: input.mimeType,
      format: fontUploadFormat(input.mimeType),
      byteSize,
      sha256: contentSha256(input.sha256),
    };
  });
}

function policy<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof FontRejected) throw error;
    throw new UploadPolicyError(
      error instanceof Error ? error.message : "The upload is not allowed.",
    );
  }
}

async function storage<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch {
    throw new ObjectStorageUnavailable();
  }
}

export function fontMimeType(format: FontFormat): string {
  return format === "ttf" ? "font/ttf" : "font/otf";
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
