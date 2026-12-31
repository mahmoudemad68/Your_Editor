import {
  AUDIO_MIX_LIMITS,
  AddMusic,
  DomainError,
  MUSIC_MOODS,
  SetAudioMix,
  applyCommand,
  chooseMusic,
  mergeSpeechRegions,
  planMusicClips,
  serializeCommand,
  type AudioMixV1,
  type EditCommand,
  type MusicRequest,
  type MusicTrack,
  type SpeechEvidence,
  type SpeechRegion,
  type Timeline,
} from "@editagent/domain";
import { fragmentId } from "./editing-tools.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

/** Port to validated media rows and stored voice activity. */
export interface AudioEvidenceReader {
  /** An uploaded and validated asset of the project that has an audio stream. */
  music(
    project: string,
    asset: string,
    signal: AbortSignal,
  ): Promise<{ readonly kind: "video" | "audio"; readonly durationUs: string }>;
  /** Detected speech of the whole source. An implementation checks both hashes. */
  speech(
    project: string,
    asset: string,
    sourceSha256: string,
    analysisSha256: string,
    signal: AbortSignal,
  ): Promise<{ readonly durationUs: string; readonly regions: readonly SpeechRegion[] }>;
}
/** Port to the music of the shared asset registry that a tool may choose without a person (US-414). */
export interface MusicLibrary {
  /** At least every track that fits the request. `chooseMusic` applies the request again. */
  tracks(request: MusicRequest, signal: AbortSignal): Promise<readonly MusicTrack[]>;
}
interface MixInput {
  /** Level of the voice; under a loudness target only its balance against the music. */
  readonly voiceGainDb: number;
  readonly musicGainDb: number;
  readonly fadeInUs: string;
  readonly fadeOutUs: string;
  readonly separationDb: number;
  readonly attackUs: string;
  readonly releaseUs: string;
  readonly speech: readonly {
    readonly assetId: string;
    readonly sourceSha256: string;
    readonly analysisSha256: string;
  }[];
}
interface MusicInput extends MixInput {
  readonly assetId: string;
  readonly sourceStartUs: string;
  readonly sourceEndUs: string;
  readonly startUs: string;
  readonly endUs: string;
  readonly fit: "loop" | "once";
}
type SelectInput = Omit<MixInput, "fadeInUs" | "fadeOutUs"> & MusicRequest;
const hex = (n: number) => "[0-9a-f]".repeat(n);
const END = "$(?![\\s\\S])";
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: `^[0-9a-f]+${END}` };
const us = {
  type: "string",
  minLength: 1,
  maxLength: 10,
  pattern: `^0${END}|^[1-9]${END}|^[1-9][0-9]+${END}`,
};
const decibels = (minimum: number, maximum: number) => ({ type: "number", minimum, maximum });
const object = (properties: Record<string, unknown>): JsonSchema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const list = (items: unknown, maxItems: number, minItems = 0) => ({
  type: "array",
  minItems,
  maxItems,
  items,
});
const { minGainDb, maxGainDb, minSeparationDb, maxSeparationDb, maxSpeechSources } =
  AUDIO_MIX_LIMITS;
const levels = {
  voiceGainDb: decibels(minGainDb, maxGainDb),
  musicGainDb: decibels(minGainDb, maxGainDb),
  fadeInUs: us,
  fadeOutUs: us,
  separationDb: decibels(minSeparationDb, maxSeparationDb),
  attackUs: us,
  releaseUs: us,
  speech: list(object({ assetId: id, sourceSha256: hash, analysisSha256: hash }), maxSpeechSources),
};
const placement = {
  assetId: id,
  sourceStartUs: us,
  sourceEndUs: us,
  startUs: us,
  endUs: us,
  fit: { type: "string", enum: ["loop", "once"], maxLength: 4 },
};
const MAX_COMMAND = 65_536;
const LEVELS =
  "voiceGainDb is the voice level. In a render to a loudness target it is the balance of voice and music: with ducking, a positive value lowers the music and a negative one raises it, at most to the loudness of the voice. Under ducked speech the music always stays separationDb below.";
const manifest = (
  identity: Pick<ToolManifest, "id" | "name" | "description" | "version">,
  input: Record<string, unknown>,
): ToolManifest => ({
  schemaVersion: 1,
  ...identity,
  inputSchema: object(input),
  outputSchema: object({
    schemaVersion: { type: "integer", const: 1 },
    kind: { type: "string", const: "timeline-proposal", maxLength: 17 },
    basisSha256: hash,
    // One canonical serialized v5 command; parseCommand validates it again before a commit.
    commands: list({ type: "string", minLength: 1, maxLength: MAX_COMMAND }, 1, 1),
    // Used sources without speech evidence: the music does not duck under them.
    unanalyzedAssetIds: list(id, 1024),
  }),
  permissions: ["project.read", "timeline.propose", "asset.read", "analysis.read"],
  capabilities: ["editing"],
  estimatedCostMicros: 0,
  maximumCostMicros: 0,
  timeoutMs: 10_000,
  mutating: true,
  validationRules: [],
});
/** 2.0.0: a loudness target with ducked music reads the voice gain as a balance. */
const MIX_VERSION = "2.0.0";
export const audioToolManifests = (): readonly ToolManifest[] => [
  manifest(
    {
      id: "018fe277-6ec0-7000-8000-218222000301",
      name: "editing.add-music",
      version: MIX_VERSION,
      description:
        "Propose a music bed from an asset of the project: placed, trimmed or looped to length, faded and ducked under the detected speech of the named sources. No speech reference means no ducking. Replaces an earlier bed. " +
        LEVELS +
        " No render.",
    },
    { ...placement, ...levels },
  ),
  manifest(
    {
      id: "018fe277-6ec0-7000-8000-218222000302",
      name: "editing.mix-audio",
      version: MIX_VERSION,
      description:
        "Propose new levels, fades and ducking for the voice and the current music bed. No speech reference means no ducking. Without a bed only the voice gain can change. " +
        LEVELS +
        " No render.",
    },
    levels,
  ),
];
export const SELECT_MUSIC_TOOL = Object.freeze({ name: "editing.select-music", version: "1.0.0" });
const { fadeInUs: _in, fadeOutUs: _out, ...chosenLevels } = levels;
const tempo = { type: "integer", minimum: 20, maximum: 300 };
export const selectMusicToolManifest = (): ToolManifest =>
  manifest(
    {
      id: "018fe277-6ec0-7000-8000-218222000303",
      ...SELECT_MUSIC_TOOL,
      description:
        "Propose a music bed for the whole video from the licensed library. It takes the track with most of the moods in the tempo range, repeats or trims it on the beat, fades it at both ends and ducks it under the detected speech of the named sources. No speech reference means no ducking. Replaces an earlier bed. " +
        LEVELS +
        " No render.",
    },
    {
      moods: {
        ...list({ type: "string", enum: [...MUSIC_MOODS], maxLength: 12 }, 5, 1),
        uniqueItems: true,
      },
      minBpm: tempo,
      maxBpm: tempo,
      ...chosenLevels,
    },
  );

class AudioTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly evidence: AudioEvidenceReader,
    private readonly plan: (
      tool: AudioTool,
      input: never,
      timeline: Timeline,
      context: ToolContext,
      signal: AbortSignal,
    ) => Promise<EditCommand>,
  ) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(input as MixInput, context, controller.signal)
      .catch((error) => {
        if (error instanceof DomainError) throw new ToolError("invalid_commands");
        throw error;
      })
      .finally(() => context.signal.removeEventListener("abort", abort));
    const cancel = async () => {
      controller.abort();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async propose(
    input: MixInput,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    const timeline = await withAbort(
      this.authority.timeline(context.projectId, context.resource.id),
      signal,
    );
    if (timeline.id !== context.resource.id || timeline.projectId !== context.projectId)
      throw new ToolError("denied");
    const command = await this.plan(this, input as never, timeline, context, signal),
      serialized = serializeCommand(command);
    if (serialized.length > MAX_COMMAND) throw new ToolError("invalid_input");
    const result = applyCommand(timeline, command).timeline,
      analyzed = new Set(input.speech.map((s) => s.assetId));
    signal.throwIfAborted();
    return {
      costMicros: 0,
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands: [serialized],
        unanalyzedAssetIds: [...voiceSources(result)].filter((asset) => !analyzed.has(asset)),
      },
    };
  }
  async music(context: ToolContext, asset: string, signal: AbortSignal) {
    await this.allowed(context, asset, ["project.read", "asset.read"], signal);
    return withAbort(this.evidence.music(context.projectId, asset, signal), signal);
  }
  /** Speech of the named sources, bounded for one command. */
  async mix(
    input: MixInput,
    trackId: string | null,
    timeline: Timeline,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<AudioMixV1> {
    const speech: SpeechEvidence[] = [];
    for (const { assetId, sourceSha256, analysisSha256 } of input.speech) {
      const source = timeline.sources.find((s) => s.id === assetId);
      if (!source || speech.some((s) => s.assetId === assetId))
        throw new ToolError("invalid_input");
      await this.allowed(context, assetId, ["project.read", "asset.read", "analysis.read"], signal);
      const { durationUs, regions } = await withAbort(
        this.evidence.speech(context.projectId, assetId, sourceSha256, analysisSha256, signal),
        signal,
      );
      if (durationUs !== String(source.durationUs)) throw new ToolError("invalid_subject");
      speech.push({
        assetId,
        sourceSha256,
        documentSha256: analysisSha256,
        regions: mergeSpeechRegions(
          regions,
          Math.floor(AUDIO_MIX_LIMITS.maxSpeechRegions / input.speech.length),
        ),
      });
    }
    return {
      schemaVersion: "1.0.0",
      voiceGainDb: input.voiceGainDb,
      music:
        trackId === null
          ? null
          : {
              trackId,
              gainDb: input.musicGainDb,
              fadeInUs: input.fadeInUs,
              fadeOutUs: input.fadeOutUs,
              ducking: speech.length
                ? {
                    separationDb: input.separationDb,
                    attackUs: input.attackUs,
                    releaseUs: input.releaseUs,
                    speech,
                  }
                : null,
            },
    };
  }
  private allowed(
    context: ToolContext,
    asset: string,
    permissions: Parameters<ToolAuthority["authorize"]>[1],
    signal: AbortSignal,
  ): Promise<void> {
    return withAbort(
      this.authority.authorize({ ...context, resource: { kind: "asset", id: asset } }, permissions),
      signal,
    );
  }
}
/** Sources that can be heard outside the music bed. */
function voiceSources(timeline: Timeline): Set<string> {
  // Nobody hears B-roll: its clips have the lowest level.
  const silent = [timeline.audioMixV1?.music?.trackId, timeline.brollV1?.trackId];
  return new Set(
    timeline.tracks
      .filter((t) => !silent.includes(t.id))
      .flatMap((t) => t.clips)
      .flatMap(({ sourceId }) => {
        const source = timeline.sources.find((s) => s.id === sourceId);
        return source && source.kind !== "image" ? [source.id as string] : [];
      }),
  );
}
async function addMusic(
  tool: AudioTool,
  input: MusicInput,
  timeline: Timeline,
  context: ToolContext,
  signal: AbortSignal,
): Promise<EditCommand> {
  const { kind, durationUs } = await tool.music(context, input.assetId, signal);
  if (BigInt(input.sourceEndUs) > BigInt(durationUs)) throw new ToolError("invalid_input");
  const trackId = fragmentId(context.executionId, "music-track");
  return AddMusic(context.executionId, timeline.id, {
    source: { id: input.assetId, kind, durationUs },
    clips: planMusicClips({
      sourceStartUs: BigInt(input.sourceStartUs),
      sourceEndUs: BigInt(input.sourceEndUs),
      startUs: BigInt(input.startUs),
      endUs: BigInt(input.endUs),
      loop: input.fit === "loop",
      frameRate: timeline.composition.frameRate,
      identify: (n) => fragmentId(context.executionId, `music-clip:${n}`),
    }),
    mix: await tool.mix(input, trackId, timeline, context, signal),
  });
}
const selectMusic =
  (library: MusicLibrary) =>
  async (
    tool: AudioTool,
    input: SelectInput,
    timeline: Timeline,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<EditCommand> => {
    const { moods, minBpm, maxBpm } = input,
      { durationUs, frameRate } = timeline.composition;
    if (minBpm > maxBpm) throw new ToolError("invalid_input");
    if (durationUs === 0n) throw new ToolError("invalid_subject");
    const request = { moods, minBpm, maxBpm },
      tracks = await withAbort(library.tracks(request, signal), signal),
      choice = chooseMusic(tracks, request, {
        durationUs,
        frameRate,
        identify: (n) => fragmentId(context.executionId, `music-clip:${n}`),
      });
    if (!choice) throw new ToolError("music_no_match");
    const { track, clips } = choice,
      trackId = fragmentId(context.executionId, "music-track"),
      fades = { fadeInUs: String(choice.fadeInUs), fadeOutUs: String(choice.fadeOutUs) };
    return AddMusic(context.executionId, timeline.id, {
      source: { id: track.assetId, kind: "audio", durationUs: String(track.durationUs) },
      clips,
      mix: await tool.mix({ ...input, ...fades }, trackId, timeline, context, signal),
    });
  };
async function mixAudio(
  tool: AudioTool,
  input: MixInput,
  timeline: Timeline,
  context: ToolContext,
  signal: AbortSignal,
): Promise<EditCommand> {
  const trackId = timeline.audioMixV1?.music?.trackId ?? null,
    mix = await tool.mix(input, trackId, timeline, context, signal);
  // Without a bed there is nothing to duck, and the references would be dropped without a word.
  if (trackId === null && input.speech.length) throw new ToolError("invalid_input");
  return SetAudioMix(context.executionId, timeline.id, { mix });
}
export function registerAudioTools(
  registry: ToolRegistry,
  authority: ToolAuthority,
  evidence: AudioEvidenceReader,
): ToolRegistry {
  const [music, mix] = audioToolManifests();
  registry.register(music!, {
    mode: "in-process",
    tool: new AudioTool(authority, evidence, addMusic),
  });
  registry.register(mix!, {
    mode: "in-process",
    tool: new AudioTool(authority, evidence, mixAudio),
  });
  return registry;
}
export function registerMusicSelectionTool(
  registry: ToolRegistry,
  authority: ToolAuthority,
  evidence: AudioEvidenceReader,
  library: MusicLibrary,
): ToolRegistry {
  registry.register(selectMusicToolManifest(), {
    mode: "in-process",
    tool: new AudioTool(authority, evidence, selectMusic(library)),
  });
  return registry;
}
