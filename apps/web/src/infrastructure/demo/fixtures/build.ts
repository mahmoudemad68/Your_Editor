import type { SilenceMeasurement, TranscriptView } from "../../../contracts/analysis-port";
import type { AssetSummary } from "../../../contracts/assets-port";
import type { DemoProvenance, NativeTitle } from "../../../contracts/workspace-mode";
import type { CaptionStyle, CaptionTrack, EditorTimeline } from "../../../editor-contract";
import type { LibraryItem } from "../../../media-library-contract";
import type { MediaDetails } from "../../../project-contract";
import type { DemoScript } from "../runtime";
import type { DemoFixture } from "./types";

/** Bump when fixture content changes; persisted demo drafts are bound to this version. */
export const FIXTURE_VERSION = "2026-12-10.1";

/** Fixed sample timestamp (integer milliseconds as a string, like the API). */
const CREATED_AT = "1765324800000";

export interface FixtureSeed {
  readonly scenarioId: string;
  /** Lowercase key used inside identifiers, e.g. `podcast_en`. */
  readonly key: string;
  readonly title: string;
  /** Name in the scenario's own script, rendered isolated beside the English title. */
  readonly nativeTitle?: NativeTitle;
  readonly description: string;
  readonly languages: readonly string[];
  readonly projectName: string;
  readonly mediaFilename: string;
  readonly durationUs: string;
  readonly transcriptLanguage: string;
  readonly direction: CaptionStyle["direction"];
  /** `[startUs, endUs, text]` authored sample lines. */
  readonly segments: readonly (readonly [string, string, string])[];
  readonly languageRegions?: readonly (readonly [string, string, string])[];
  readonly transcriptStatus?: "completed" | "failed" | "pending";
  readonly rejectedMedia?: { readonly filename: string; readonly code: "unsupported_codec" };
  readonly script?: DemoScript;
  readonly note: string;
}

export function provenanceFor(scenarioId: string, note: string): DemoProvenance {
  return {
    kind: "synthetic-fixture",
    simulated: true,
    fixtureId: scenarioId,
    fixtureVersion: FIXTURE_VERSION,
    author: "EditAgent UI program (authored sample)",
    license: "Synthetic sample text written for this demo; no third-party media or recordings.",
    note,
  };
}

const sampleToken = (key: string, name: string) => `demo_sha_${key}_${name}`;

function details(
  id: string,
  projectId: string,
  filename: string,
  durationUs: string,
  rejected: boolean,
): MediaDetails {
  return {
    validationStatus: rejected ? "rejected" : "validated",
    rejectionCode: rejected ? "unsupported_codec" : null,
    rejectionMessage: rejected ? "The sample uses a codec the editor does not accept." : null,
    id,
    projectId,
    kind: "video",
    displayFilename: filename,
    inspectionStatus: rejected ? "failed" : "completed",
    duration: rejected ? null : durationUs,
    container: rejected ? null : "mp4",
    videoCodec: rejected ? null : "h264",
    audioCodec: rejected ? null : "aac",
    width: rejected ? null : 1920,
    height: rejected ? null : 1080,
    displayWidth: rejected ? null : 1920,
    displayHeight: rejected ? null : 1080,
    rotation: rejected ? null : 0,
    frameRateNumerator: rejected ? null : "30",
    frameRateDenominator: rejected ? null : "1",
    frameRateMode: rejected ? null : "constant",
    colorSpace: rejected ? null : "bt709",
    audioChannels: rejected ? null : 2,
    sampleRate: rejected ? null : 48000,
    streams: rejected
      ? null
      : [
          {
            codecType: "video",
            codecName: "h264",
            width: 1920,
            height: 1080,
            sampleRate: null,
            channels: null,
          },
          {
            codecType: "audio",
            codecName: "aac",
            width: null,
            height: null,
            sampleRate: 48000,
            channels: 2,
          },
        ],
    inspectionError: rejected ? "The sample uses a codec the editor does not accept." : null,
  };
}

function libraryItem(value: MediaDetails): LibraryItem {
  return {
    id: value.id,
    displayFilename: value.displayFilename,
    kind: value.kind,
    duration: value.duration,
    inspectionStatus: value.inspectionStatus,
    validationStatus: value.validationStatus,
    rejectionCode: value.rejectionCode,
    rejectionMessage: value.rejectionMessage,
    inspectionError: value.inspectionError,
    createdAt: CREATED_AT,
    // No preview media ships with the demo; previews are reported unavailable.
    previews: { proxy: false, poster: false, sprite: false },
  };
}

function timeline(seed: FixtureSeed, mediaId: string, outPointUs: string): EditorTimeline {
  const style: CaptionStyle = {
    color: "#ffffff",
    background: "#000000",
    highlight: "#e0a34a",
    outline: "#000000",
    outlinePx: 2,
    shadowPx: 0,
    font: "DejaVu Sans",
    fontSize: 48,
    direction: seed.direction,
    preset: "vertical",
    marginPermille: 100,
  };
  const end = BigInt(outPointUs);
  const captions: CaptionTrack = {
    id: `demo_captions_${seed.key}`,
    assetId: mediaId,
    sourceSha256: sampleToken(seed.key, "source"),
    style,
    // Authored sample timing, not analyzer output.
    evidence: {
      kind: "human-timed",
      documentSha256: sampleToken(seed.key, "captions"),
      version: "demo",
    },
    blocks: seed.segments
      .filter(([startUs]) => BigInt(startUs) < end)
      .map(([startUs, endUs, text]) => {
        const clippedEnd = BigInt(endUs) > end ? outPointUs : endUs;
        return {
          startUs,
          endUs: clippedEnd,
          lines: [[{ text, startUs, endUs: clippedEnd, confidence: null }]],
        };
      }),
  };
  return {
    timeline: {
      id: `demo_timeline_${seed.key}`,
      projectId: `demo_project_${seed.key}`,
      composition: {
        width: 1080,
        height: 1920,
        durationUs: outPointUs,
        frameRate: { numerator: "30", denominator: "1" },
      },
      tracks: [
        {
          id: `demo_track_${seed.key}_video`,
          clips: [
            {
              id: `demo_clip_${seed.key}_1`,
              sourceId: mediaId,
              inPoint: "0",
              outPoint: outPointUs,
              timelineStartUs: "0",
            },
          ],
        },
      ],
      captionsV1: captions.blocks.length > 0 ? [captions] : [],
    },
    stateSha256: sampleToken(seed.key, outPointUs === seed.durationUs ? "state_v1" : "state_v2"),
  };
}

function transcript(seed: FixtureSeed): TranscriptView {
  if (seed.transcriptStatus === "failed")
    return { status: "failed", reason: "Speech analysis failed on this sample (simulated)." };
  if (seed.transcriptStatus === "pending") return { status: "pending" };
  return {
    status: "completed",
    language: seed.transcriptLanguage,
    segments: seed.segments.map(([startUs, endUs, text], index) => ({
      id: `demo_segment_${seed.key}_${index + 1}`,
      startUs,
      endUs,
      text,
    })),
    languageRegions: seed.languageRegions
      ? seed.languageRegions.map(([startUs, endUs, language]) => ({ startUs, endUs, language }))
      : null,
  };
}

/** The samples hold no silence measurement, and the editor says so too. */
const silence = (seed: FixtureSeed): SilenceMeasurement =>
  seed.transcriptStatus === "pending" ? "pending" : "unavailable";

export function buildFixture(seed: FixtureSeed): DemoFixture {
  const provenance = provenanceFor(seed.scenarioId, seed.note);
  const projectId = `demo_project_${seed.key}`;
  const mediaId = `demo_media_${seed.key}_1`;
  const main = details(mediaId, projectId, seed.mediaFilename, seed.durationUs, false);
  const media = [{ library: libraryItem(main), details: main }];
  if (seed.rejectedMedia) {
    const rejected = details(
      `demo_media_${seed.key}_2`,
      projectId,
      seed.rejectedMedia.filename,
      seed.durationUs,
      true,
    );
    media.push({ library: libraryItem(rejected), details: rejected });
  }
  const reelUs = BigInt(seed.durationUs) > 45_000_000n ? "45000000" : seed.durationUs;
  const assets: AssetSummary[] = [
    {
      assetId: `demo_asset_${seed.key}_font`,
      kind: "font",
      name: "Sample caption font entry",
      eligibility: "approved",
      licence: "Placeholder entry; no font file is included in the demo.",
      provenance,
    },
    {
      assetId: `demo_asset_${seed.key}_music`,
      kind: "audio",
      name: "Sample background music entry",
      eligibility: "pending-review",
      licence:
        "Sample entry awaiting simulated licence review. The Audio panel offers separate synthetic previews.",
      provenance,
    },
  ];
  return {
    scenarioId: seed.scenarioId,
    title: seed.title,
    nativeTitle: seed.nativeTitle ?? null,
    description: seed.description,
    languages: seed.languages,
    provenance,
    project: {
      id: projectId,
      name: seed.projectName,
      role: "owner",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    media,
    analysis: [
      {
        mediaAssetId: mediaId,
        sourceSha256: sampleToken(seed.key, "source"),
        transcript: transcript(seed),
        silence: silence(seed),
        provenance,
      },
    ],
    timeline: timeline(seed, mediaId, seed.durationUs),
    editedTimeline: reelUs === seed.durationUs ? null : timeline(seed, mediaId, reelUs),
    agentPlan: {
      planSummary: [
        "Keep the strongest opening line as the hook.",
        `Trim the sample to ${Number(BigInt(reelUs) / 1_000_000n)} seconds for a vertical Reel.`,
        "Add captions from the authored sample transcript.",
      ],
      stages: [
        { name: "Read sample analysis", tool: "analysis.read", status: "pending" },
        { name: "Plan edit", tool: null, status: "pending" },
        { name: "Trim clip", tool: "timeline.trim", status: "pending" },
        { name: "Add captions", tool: "captions.add", status: "pending" },
      ],
      appliedChanges: [
        `Clip trimmed to ${Number(BigInt(reelUs) / 1_000_000n)} seconds (simulated).`,
        "Caption track added from sample text (simulated).",
      ],
    },
    settings: {
      projectId,
      targetPlatform: "reels",
      targetDurationUs: reelUs,
      brandKitId: null,
      provenance,
    },
    assets,
    script: seed.script ?? {},
  };
}
