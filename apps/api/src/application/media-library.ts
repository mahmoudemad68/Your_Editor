import {
  IMAGE_MIME_TYPES,
  type DerivedAsset,
  type DerivedAssetRepository,
  type IObjectStorage,
  type MediaAsset,
  type MediaAssetId,
  type MediaAssetRepository,
  type ProjectId,
  type ProjectRepository,
  type UserId,
} from "@editagent/domain";
import { GetMediaDetails } from "./media-details.js";
import { ProjectNotFoundError } from "./project-access.js";
import { type SpeechBudget } from "./speech-budget.js";
import {
  MAX_SPEECH_SLICE_US,
  type RangeObjectStorage,
  readSpeechSlice,
  SPEECH_DERIVATION,
  type SpeechRange,
} from "./speech-slice.js";
import { ObjectStorageUnavailable } from "./upload-errors.js";

/** A request that somebody still waits for: until the signal, and until a time that never moves. */
export interface OpenRequest {
  readonly signal: AbortSignal;
  /** On the clock of `performance.now()`. */
  readonly endsAt: number;
}
/** Read-only port: the API never generates or schedules derivatives. */
export interface DerivedAssetReader extends Pick<DerivedAssetRepository, "listByMediaAsset"> {
  /** With `request` the lookup takes no longer than the request may, and few of them run at once. */
  listByMediaAsset(id: MediaAssetId, request?: OpenRequest): Promise<readonly DerivedAsset[]>;
}
/** The storage that previews need. `stat` hashes a whole object, which is too slow for a preview. */
export interface PreviewObjectStorage extends IObjectStorage, RangeObjectStorage {
  /** Whether an object of exactly this size exists. Reads no content. */
  isStored(key: string, byteSize: bigint): Promise<boolean>;
}
export interface SpriteLayout {
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  timestampsUs: string[];
}
export interface PreviewSelection {
  proxy: DerivedAsset | null;
  poster: DerivedAsset | null;
  sprite: { asset: DerivedAsset; layout: SpriteLayout } | null;
  /**
   * 16 kHz mono speech extracted from the current source (US-128 `asr`). Only a file whose times
   * are known to be those of the source is ever here, for the preview and for the sound alike.
   */
  speech: DerivedAsset | null;
}

/** The caller may see the source, but it has no speech for the range. */
export class SpeechNotAvailable extends Error {
  constructor() {
    super("Speech is not available for this range of the media.");
  }
}
/** The caller is gone, or the time for the answer is over. Nobody reads what would be written. */
export class SpeechAbandoned extends Error {
  constructor() {
    super("The speech request is closed.");
    this.name = "SpeechAbandoned";
  }
}
const SPEECH_TIMEOUT_MS = 15_000;

/** Throws once nobody waits any more. The time counts too, because its timer can run late. */
export function assertOpen({ signal, endsAt }: OpenRequest): void {
  if (signal.aborted || performance.now() >= endsAt) throw new SpeechAbandoned();
}

/** The result of the work, unless the request closes first. A later result or failure is dropped. */
async function whileOpen<T>(request: OpenRequest, work: Promise<T>): Promise<T> {
  let close = () => {};
  const closed = new Promise<never>((_resolve, reject) => {
    close = () => reject(new SpeechAbandoned());
  });
  if (request.signal.aborted) close();
  request.signal.addEventListener("abort", close, { once: true });
  try {
    const result = await Promise.race([work, closed]);
    assertOpen(request);
    return result;
  } finally {
    request.signal.removeEventListener("abort", close);
  }
}

/** Newest usable persisted candidate per variant; createdAt DESC, UUID DESC.
 * Historical policies remain valid. No parameter signatures are hardcoded. The speech is the
 * exception: it is cut by time, so only a derivation whose times are known is usable.
 * Membership and source ownership are checked before reading or signing objects.
 */
export class MediaLibrary {
  private readonly details: GetMediaDetails;
  constructor(
    private readonly projects: ProjectRepository,
    private readonly media: MediaAssetRepository,
    private readonly derived: DerivedAssetReader,
    private readonly objects: PreviewObjectStorage,
    private readonly ttl: number,
    private readonly budget: SpeechBudget,
  ) {
    this.details = new GetMediaDetails(projects, media);
  }

  async list(actor: UserId, projectId: ProjectId) {
    const loaded = await this.projects.findById(projectId);
    if (!loaded || !loaded.project.isListed() || loaded.project.roleOf(actor) === null)
      throw new ProjectNotFoundError();
    const assets = await this.media.listByProject(projectId);
    return Promise.all(
      [...assets]
        .filter((asset) => asset.projectId === projectId)
        .sort((a, b) => compareOrder(a, b))
        .map(async (asset) => ({ asset, previews: await this.select(asset) })),
    );
  }

  /** `speech` also asks whether the source can be heard, for a caller that is about to play it. */
  async preview(
    actor: UserId,
    projectId: ProjectId,
    id: MediaAssetId,
    { speech = false }: { speech?: boolean } = {},
  ) {
    const asset = await this.details.execute(actor, projectId, id);
    const selection = await this.select(asset);
    const sign = async (key: string | null | undefined) => {
      if (!key) return { available: false, url: null };
      try {
        const signed = await this.objects.presignGet(key, this.ttl);
        return { available: true, url: signed.url };
      } catch {
        throw new ObjectStorageUnavailable();
      }
    };
    const [image, proxy, poster, sprite, speechAudio] = await Promise.all([
      sign(imageKey(asset)),
      sign(selection.proxy?.artifact?.storageKey),
      sign(selection.poster?.artifact?.storageKey),
      sign(selection.sprite?.asset.artifact?.storageKey),
      speech ? this.speechAvailable(selection.speech) : undefined,
    ]);
    return {
      expiresInSeconds: this.ttl,
      frameRate: constantFrameRate(asset),
      image,
      proxy,
      poster,
      sprite: { ...sprite, layout: selection.sprite?.layout ?? null },
      ...(speechAudio === undefined
        ? {}
        : {
            speechAudio: { available: speechAudio, picture: provenPicture(asset, selection) },
          }),
    };
  }

  /**
   * The extracted speech in the range as a complete WAV file. No URL to the whole file leaves.
   *
   * The place in the budget belongs to the request from the moment it is taken: closing the request
   * gives it back, whatever a lookup or a read is still doing. An answer keeps it until then, that
   * is until the caller has all of it. A request without an answer gives it back at once.
   */
  async speech(
    actor: UserId,
    projectId: ProjectId,
    id: MediaAssetId,
    range: SpeechRange,
    request: OpenRequest,
  ): Promise<Uint8Array> {
    const asset = await this.details.execute(actor, projectId, id);
    assertOpen(request);
    // Nothing can close the request between these two.
    const leave = this.budget.enter(actor);
    request.signal.addEventListener("abort", leave, { once: true });
    try {
      return await this.readSpeech(asset, range, request);
    } catch (error) {
      request.signal.removeEventListener("abort", leave);
      leave();
      throw error;
    }
  }

  private async readSpeech(
    asset: MediaAsset,
    range: SpeechRange,
    request: OpenRequest,
  ): Promise<Uint8Array> {
    const { speech } = await whileOpen(request, this.select(asset, request));
    const artifact = speech?.artifact;
    if (
      !artifact ||
      asset.duration === null ||
      range.endUs > asset.duration ||
      range.endUs - range.startUs > MAX_SPEECH_SLICE_US
    )
      throw new SpeechNotAvailable();
    let wav: Uint8Array | null;
    try {
      wav = await whileOpen(
        request,
        readSpeechSlice(
          this.objects,
          {
            key: artifact.storageKey,
            byteSize: Number(artifact.byteSize),
            sourceDurationUs: asset.duration,
          },
          range,
          AbortSignal.any([request.signal, AbortSignal.timeout(SPEECH_TIMEOUT_MS)]),
        ),
      );
    } catch (error) {
      if (error instanceof SpeechAbandoned) throw error;
      throw new ObjectStorageUnavailable();
    }
    if (wav === null) throw new SpeechNotAvailable();
    return wav;
  }

  /** A row can outlive its object, and the player would then have nothing to play. */
  private async speechAvailable(asset: DerivedAsset | null): Promise<boolean> {
    if (!asset?.artifact) return false;
    const { storageKey, byteSize } = asset.artifact;
    try {
      return await this.objects.isStored(storageKey, BigInt(byteSize));
    } catch {
      throw new ObjectStorageUnavailable();
    }
  }

  private async select(source: MediaAsset, request?: OpenRequest): Promise<PreviewSelection> {
    const selected: PreviewSelection = {
      proxy: null,
      poster: null,
      sprite: null,
      speech: null,
    };
    if (
      source.kind !== "video" ||
      source.inspectionStatus !== "completed" ||
      source.validation.status !== "validated"
    )
      return selected;
    const candidates = [...(await this.derived.listByMediaAsset(source.id, request))].sort((a, b) =>
      compareOrder(b, a),
    );
    for (const asset of candidates) {
      const artifact = asset.artifact;
      // Never authorize from metadata alone, even when an adapter returns a bad association.
      if (asset.mediaAssetId !== source.id || artifact?.projectId !== source.projectId) continue;
      const variant = artifact.metadata["variant"];
      if (variant === "proxy" && asset.kind === "proxy" && selected.proxy === null)
        selected.proxy = asset;
      if (variant === "poster" && asset.kind === "thumbnail" && selected.poster === null)
        selected.poster = asset;
      if (variant === "sprite" && asset.kind === "thumbnail" && selected.sprite === null) {
        const layout = spriteLayout(artifact.metadata["parameters"], source.duration);
        if (layout) selected.sprite = { asset, layout };
      }
      if (
        variant === "asr" &&
        asset.kind === "extracted-audio" &&
        selected.speech === null &&
        madeFrom(asset, source, SPEECH_DERIVATION)
      )
        selected.speech = asset;
    }
    return selected;
  }
}

/** Whether a derivative was made from the current bytes and duration, by this derivation version. */
function madeFrom(asset: DerivedAsset, source: MediaAsset, version: string): boolean {
  return (
    source.duration !== null &&
    parameter(asset, "version") === version &&
    parameter(asset, "sourceSha256") === source.contentSha256 &&
    parameter(asset, "sourceDurationUs") === String(source.duration)
  );
}

/** A setting that a derivative was made with, as its row records it. */
function parameter(asset: DerivedAsset, name: string): unknown {
  const parameters = asset.artifact?.metadata["parameters"];
  return typeof parameters === "object" && parameters !== null
    ? (parameters as Record<string, unknown>)[name]
    : undefined;
}

/**
 * Where the proxy's picture lies on the timeline of the speech. Null unless the inspection proved
 * it, and unless both files come from the same current bytes with the presets the proof is about.
 */
function provenPicture(
  source: MediaAsset,
  { proxy, speech }: PreviewSelection,
): { originUs: string; endUs: string } | null {
  const proof = source.pictureTiming;
  if (proof === null || proxy === null || speech === null) return null;
  return [proxy, speech].every((asset) => madeFrom(asset, source, proof.derivation))
    ? { originUs: proof.originUs, endUs: proof.endUs }
    : null;
}

/** A still picture has no derivative: the browser draws the validated original, like a render. The
 * entity accepts only the content-addressed key of its own project. */
function imageKey(asset: MediaAsset): string | null {
  return asset.kind === "image" &&
    asset.inspectionStatus === "completed" &&
    asset.validation.status === "validated" &&
    IMAGE_MIME_TYPES.includes(asset.mimeType ?? "")
    ? asset.storageKey
    : null;
}

/** The proxy has its own rate, so the browser needs this one to find a source frame in it. */
function constantFrameRate(asset: MediaAsset) {
  const { frameRateMode, frameRateNumerator, frameRateDenominator } = asset;
  return frameRateMode === "constant" &&
    frameRateNumerator !== null &&
    frameRateDenominator !== null
    ? { numerator: String(frameRateNumerator), denominator: String(frameRateDenominator) }
    : null;
}

function compareOrder(a: { createdAt: bigint; id: string }, b: { createdAt: bigint; id: string }) {
  return a.createdAt === b.createdAt
    ? a.id < b.id
      ? -1
      : a.id > b.id
        ? 1
        : 0
    : a.createdAt < b.createdAt
      ? -1
      : 1;
}

/** Whitelist geometry and integer timestamps only; no arbitrary metadata leaves the API. */
export function spriteLayout(value: unknown, duration: bigint | null): SpriteLayout | null {
  if (typeof value !== "object" || value === null) return null;
  const p = value as Record<string, unknown>;
  const { tileWidth, tileHeight, columns, rows, timestampsUs } = p;
  if (
    tileWidth !== 160 ||
    tileHeight !== 90 ||
    typeof columns !== "number" ||
    !Number.isInteger(columns) ||
    columns < 1 ||
    columns > 5 ||
    typeof rows !== "number" ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > 20 ||
    !Array.isArray(timestampsUs) ||
    timestampsUs.length < 1 ||
    timestampsUs.length > 20 ||
    timestampsUs.length > columns * rows ||
    rows !== Math.ceil(timestampsUs.length / columns)
  )
    return null;
  const normalized: string[] = [];
  for (const value of timestampsUs) {
    const text =
      typeof value === "string"
        ? value
        : typeof value === "number" && Number.isSafeInteger(value)
          ? String(value)
          : "";
    if (!/^(0|[1-9][0-9]*)$/.test(text)) return null;
    const at = BigInt(text);
    if (
      duration === null ||
      at >= duration ||
      (normalized.length > 0 && at <= BigInt(normalized[normalized.length - 1]!))
    )
      return null;
    normalized.push(text);
  }
  return { tileWidth, tileHeight, columns, rows, timestampsUs: normalized };
}
