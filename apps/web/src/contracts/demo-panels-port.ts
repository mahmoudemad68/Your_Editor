import type { CaptionStyle, EditorApi, EditorTimeline } from "../editor-contract";
import type { ApiResult } from "../project-contract";

export type DemoEffect =
  | { kind: "dissolve"; durationMs: number }
  | { kind: "warm"; intensity: number }
  | { kind: "title"; text: string };

export const DEMO_MUSIC = ["blue-hour", "market-morning", "river-lights"] as const;
export type DemoMusic = (typeof DEMO_MUSIC)[number];

export interface DemoMix {
  music: DemoMusic | null;
  voiceover: boolean;
  dialogueGain: number;
  musicGain: number;
  ducking: boolean;
  noiseReduction: boolean;
}

export const DEFAULT_DEMO_MIX: Readonly<DemoMix> = {
  music: null,
  voiceover: false,
  dialogueGain: 0,
  musicGain: -12,
  ducking: true,
  noiseReduction: false,
};

export interface DemoCaptionCorrection {
  startUs: string;
  endUs: string;
  text: string;
}

export interface DemoPanelState {
  effects?: Record<string, Partial<Record<DemoEffect["kind"], DemoEffect>>>;
  mix?: DemoMix;
  captionStyles?: Record<string, CaptionStyle>;
  corrections?: Record<string, Record<number, DemoCaptionCorrection>>;
}

export type DemoPanelEdit =
  | {
      kind: "effect";
      clipId: string;
      effect: DemoEffect | { kind: DemoEffect["kind"]; remove: true };
    }
  | { kind: "mix"; values: Partial<DemoMix> }
  | { kind: "caption-style"; trackId: string; style: CaptionStyle }
  | {
      kind: "caption-correction";
      trackId: string;
      index: number;
      correction: DemoCaptionCorrection;
    };

export interface DemoPanelEditorApi extends EditorApi {
  editDemoPanel(
    projectId: string,
    timelineId: string,
    stateSha256: string,
    edit: DemoPanelEdit,
    signal: AbortSignal,
  ): Promise<ApiResult<DemoPanelTimeline>>;
  prepareDemoSidecar(
    projectId: string,
    timelineId: string,
    stateSha256: string,
    signal: AbortSignal,
  ): Promise<ApiResult<DemoPanelTimeline>>;
}

export type DemoPanelTimeline = EditorTimeline & { demoPanels?: DemoPanelState };
