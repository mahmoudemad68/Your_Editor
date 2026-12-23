/** Renders an edited timeline with the production FFmpeg cut renderer and output checks. */
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { FFprobeMediaProbe, FfmpegError } from "../../../packages/media-core/dist/index.js";
import { renderEngine } from "../../../workers/render-worker/dist/application/strategy-selection.js";
import {
  expectedTimelineAudio,
  stagedAudioSources,
} from "../../../workers/render-worker/dist/infrastructure/audio-contract.js";
import { parseRenderInput } from "../../../workers/render-worker/dist/infrastructure/contract.js";
import { renderFfmpegCut } from "../../../workers/render-worker/dist/infrastructure/ffmpeg-render.js";
import { validateOutput } from "../../../workers/render-worker/dist/infrastructure/probe-output.js";
import { hashStream } from "../storage.mjs";
import { repositoryRoot } from "../validate.mjs";

const TIMEOUT_MS = 600_000;
export const renderVersion = () =>
  JSON.parse(
    readFileSync(resolve(repositoryRoot, "workers/render-worker/dist/bundle/catalog.json"), "utf8"),
  ).renderVersion;

const notAttempted = (reason) => ({ attempted: false, succeeded: false, reason });
/** A bounded code for the report. Paths and command output stay out of it. */
const failureCode = (error) =>
  error instanceof FfmpegError
    ? `ffmpeg_${error.code}`
    : /^[a-z_]{1,64}$/.test(error?.code ?? "")
      ? error.code
      : "render_failed";

/** `work` is an existing directory of this item. The output is work/output.mp4. */
export async function renderEdit(snapshot, source, work) {
  let input;
  try {
    input = parseRenderInput({
      schemaVersion: 1,
      renderVersion: renderVersion(),
      compositionId: "TimelineV1",
      correlationId: createHash("sha256").update(snapshot.id).digest("hex").slice(0, 32),
      props: {
        timeline: snapshot,
        background: "#000000",
        captionStyle: {
          color: "#ffffff",
          background: "#000000",
          fontSize: 28,
          direction: "auto",
        },
        components: [],
      },
    });
  } catch {
    return notAttempted("The render worker does not admit this timeline.");
  }
  if (renderEngine(input) !== "ffmpeg")
    return notAttempted("The timeline needs the Remotion engine, which the harness does not run.");
  const signal = globalThis.AbortSignal.timeout(TIMEOUT_MS),
    output = resolve(work, "output.mp4"),
    name = `${source.sha256}.mp4`,
    assets = [
      {
        sourceId: snapshot.sources[0].id,
        kind: "video",
        durationUs: source.durationUs,
        sha256: source.sha256,
        byteSize: Number(source.sizeBytes),
        name,
      },
    ];
  try {
    await symlink(source.path, resolve(work, name));
    const audio = await stagedAudioSources(input, assets, work, signal);
    await renderFfmpegCut(input, assets, work, signal, () => {});
    const checked = await validateOutput(
        output,
        input,
        signal,
        expectedTimelineAudio(input, audio),
      ),
      // The validated contract duration is the expected one. The metric needs the measured one.
      probe = await new FFprobeMediaProbe({ timeoutMs: 10_000 }).inspect({
        filePath: output,
        signal,
      }),
      { sha256, sizeBytes } = await hashStream(createReadStream(output));
    return {
      attempted: true,
      succeeded: true,
      backend: "ffmpeg",
      durationUs: String(probe.duration),
      videoFrames: checked.decodedFrames,
      sha256,
      sizeBytes,
    };
  } catch (error) {
    return { attempted: true, succeeded: false, backend: "ffmpeg", reason: failureCode(error) };
  } finally {
    await rm(resolve(work, name), { force: true });
  }
}
