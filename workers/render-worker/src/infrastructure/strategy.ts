import { readFile } from "node:fs/promises";
import { PermanentJobError } from "@editagent/job-queue";
import { FFprobeMediaProbe } from "@editagent/media-core";
import path from "node:path";
import type {
  IRenderStrategy,
  RenderInput,
  RenderProgress,
  IRenderAssetResolver,
  IRenderFonts,
  IFinishedRenders,
  RenderArtifact,
  ResolvedAsset,
  VerifiedAsset,
} from "../application/ports.js";
import { parseRenderInput, outputKey } from "./contract.js";
import { fitWorkspace, renderSignature, stageAssets } from "./asset-staging.js";
import { remoteRender } from "./remote-render.js";
import { RenderObjects, workspace } from "./storage.js";
import { validateOutput } from "./probe-output.js";
import { compositionTiming } from "../application/timeline-mapping.js";
import { projectFontIds } from "../application/render-text.js";
import { renderEngine } from "../application/strategy-selection.js";
import { expectedTimelineAudio } from "./audio-contract.js";
import { hasLoudnessRules, timelineSourcesAudible } from "./output-loudness.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { contentHash } from "@editagent/tool-sdk";
import { RenderValidationV1Schema } from "@editagent/schemas";
class StoredRenderStrategy implements IRenderStrategy {
  constructor(
    private objects: RenderObjects,
    private timeoutMs: number,
    private assets?: IRenderAssetResolver,
    private readonly engine: "remotion" | "ffmpeg" = "remotion",
    private readonly fonts?: IRenderFonts,
    private readonly finished?: IFinishedRenders,
  ) {}
  async discard(artifact: RenderArtifact) {
    await this.objects.remove(artifact.objectKey, artifact.inputSha256);
  }
  async render(
    raw: RenderInput,
    projectId: string,
    jobId: string,
    signal: AbortSignal,
    progress: (p: RenderProgress) => void,
  ) {
    const input = parseRenderInput(raw),
      key = outputKey(input.renderVersion, projectId, jobId);
    const catalog = JSON.parse(
      await readFile(path.join(__dirname, "../bundle/catalog.json"), "utf8"),
    ) as { renderVersion: string };
    if (input.renderVersion !== catalog.renderVersion)
      throw new PermanentJobError("Unsupported render version.");
    if (input.compositionId === "TimelineV1" && input.props.timeline.projectId !== projectId)
      throw new PermanentJobError("Timeline project does not match subject.");
    const resolved =
      input.compositionId === "TimelineV1"
        ? await this.assets?.resolve(projectId, input.props.timeline.sources, signal, input.profile)
        : [];
    if (!resolved) throw new PermanentJobError("Asset resolver unavailable.");
    if (
      input.compositionId === "TimelineV1" &&
      input.props.timeline.captionsV1?.some(
        (c) =>
          !resolved.some(
            (a) =>
              a.sourceId === c.assetId &&
              a.sha256 === c.sourceSha256 &&
              a.durationUs === c.sourceDurationUs,
          ),
      )
    )
      throw new PermanentJobError("Caption source provenance differs from verified media.");
    const fontIds = projectFontIds(input);
    if (fontIds.length > 0 && !this.fonts) throw new PermanentJobError("Font staging unavailable.");
    const fonts = fontIds.length > 0 ? await this.fonts!.resolve(projectId, fontIds) : [];
    const fitting = fitWorkspace(resolved, fonts);
    const audioSources = new Set(resolved.filter((a) => a.audioPresent).map((a) => a.sourceId));
    const audioPresent = expectedTimelineAudio(input, audioSources);
    const signature = renderSignature(input, resolved);
    const stage = await workspace();
    try {
      const existing = await this.objects.find(key, signature, signal);
      const output = path.join(stage.work, "output.mp4");
      if (existing) {
        await this.objects.stage(key, output, existing, signal);
        // These exact bytes passed the source comparison before they were uploaded.
        const measured = await validateOutput(
          output,
          input,
          signal,
          audioPresent,
          undefined,
          hasLoudnessRules(input) ? async () => false : undefined,
        );
        const artifact: RenderArtifact = {
          objectKey: key,
          ...existing,
          loudness: measured.loudness ?? null,
          renderVersion: input.renderVersion,
          inputSha256: signature,
          ...(input.compositionId === "TimelineV1"
            ? {
                validation: renderProof(
                  measured,
                  input,
                  jobId,
                  existing.sha256,
                  signature,
                  audioPresent,
                ),
              }
            : {}),
        };
        await this.finished?.keep({ jobId, input, artifact, file: output });
        return artifact;
      }
      const assets = await stageAssets(this.objects, fitting, stage.work, signal, {
        jobId,
        correlationId: input.correlationId,
      });
      // Font downloads use up the time of the render itself, not extra time.
      const deadline = Date.now() + this.timeoutMs;
      if (fonts.length > 0)
        await this.fonts!.stage(
          fonts,
          stage.work,
          AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
        );
      const timeoutMs = Math.max(1, deadline - Date.now());
      let engine = this.engine;
      if (engine === "ffmpeg" && renderEngine(input) !== "ffmpeg") engine = "remotion";
      if (engine === "ffmpeg") {
        const probe = new FFprobeMediaProbe({ timeoutMs: 10000 });
        for (const asset of assets) {
          // A proxy always runs at 30 fps and is converted; an original must match exactly.
          if (
            !(await probe.supportsCutRendering(
              {
                filePath: path.join(stage.work, asset.proxy?.name ?? asset.name),
                signal,
              },
              asset.proxy ? undefined : compositionTiming(input).frameRate,
            ))
          ) {
            engine = "remotion";
            break;
          }
        }
      }
      await remoteRender(
        stage.token,
        input,
        timeoutMs,
        signal,
        progress,
        assets.map(stagedIdentity),
        engine,
        fonts.map(({ objectKey: _key, ...font }) => font),
      );
      const measured = await validateOutput(
        output,
        input,
        signal,
        audioPresent,
        undefined,
        hasLoudnessRules(input)
          ? () => timelineSourcesAudible(input, assets, audioSources, stage.work, signal)
          : undefined,
      );
      const saved = await this.objects.put(key, signature, output, signal);
      signal.throwIfAborted();
      const artifact: RenderArtifact = {
        objectKey: key,
        ...saved,
        loudness: measured.loudness ?? null,
        renderVersion: input.renderVersion,
        inputSha256: signature,
        ...(input.compositionId === "TimelineV1"
          ? {
              validation: renderProof(
                measured,
                input,
                jobId,
                saved.sha256,
                signature,
                audioPresent,
              ),
            }
          : {}),
      };
      await this.finished?.keep({ jobId, input, artifact, file: output });
      return artifact;
    } catch (error) {
      // The same input renders to the same file, so another attempt cannot repair it.
      if (error instanceof RenderOutputError && !signal.aborted)
        throw new PermanentJobError(error.code);
      throw error;
    } finally {
      if (signal.aborted)
        try {
          await this.objects.remove(key, signature);
        } finally {
          await stage.close();
        }
      else await stage.close();
    }
  }
}
/** Only the content identity crosses into the executor, never storage keys. */
function stagedIdentity({
  objectKey: _key,
  audioPresent: _audio,
  proxy,
  ...asset
}: ResolvedAsset): VerifiedAsset {
  if (!proxy) return asset;
  const { sha256, byteSize, name } = proxy;
  return { ...asset, proxy: { sha256, byteSize, name } };
}
function renderProof(
  measured: Awaited<ReturnType<typeof validateOutput>>,
  input: Extract<RenderInput, { compositionId: "TimelineV1" }>,
  jobId: string,
  sha: string,
  signature: string,
  audioPresent: boolean,
) {
  return RenderValidationV1Schema.parse({
    schemaVersion: "1.0.0",
    jobId,
    artifactSha256: sha,
    inputSha256: signature,
    timelineSha256: contentHash(input.props.timeline),
    renderVersion: input.renderVersion,
    durationUs: measured.videoDurationUs,
    videoFrames: measured.decodedFrames,
    audioPresent,
    videoCodec: "h264",
    audioCodec: audioPresent ? "aac" : null,
    width: measured.width,
    height: measured.height,
    frameRate: measured.frameRate,
    validation: "render_worker_ffprobe_v1",
  });
}
export class RemotionRenderStrategy extends StoredRenderStrategy {
  /** Without `fonts`, a render that needs a project font is refused. */
  constructor(
    objects: RenderObjects,
    timeoutMs: number,
    assets?: IRenderAssetResolver,
    fonts?: IRenderFonts,
    finished?: IFinishedRenders,
  ) {
    super(objects, timeoutMs, assets, "remotion", fonts, finished);
  }
}
/** Never draws text, so it needs no fonts. */
export class FFmpegRenderStrategy extends StoredRenderStrategy {
  constructor(
    objects: RenderObjects,
    timeoutMs: number,
    assets: IRenderAssetResolver,
    finished?: IFinishedRenders,
  ) {
    super(objects, timeoutMs, assets, "ffmpeg", undefined, finished);
  }
}
