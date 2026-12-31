/** Inputs of the shared composition. No browser, queue, SQL or object-storage types. */
import type {
  LoudnessTarget,
  RenderProfile,
  SourceSnapshot,
  TimelineSnapshot,
} from "@editagent/domain";
export interface FixtureInput {
  readonly schemaVersion: 1;
  readonly renderVersion: string;
  readonly compositionId: "FixtureV1";
  readonly width: number;
  readonly height: number;
  readonly frameRate: { numerator: number; denominator: number };
  readonly durationInFrames: number;
  readonly props: { title: string; background: string };
  readonly correlationId: string;
}
export type ComponentBinding =
  | { readonly componentId: string; readonly type: "solid-v1"; readonly props: { color: string } }
  | {
      readonly componentId: string;
      readonly type: "title-v1";
      readonly props: { color: string; text: string; background: string; fontSize: number };
    };
export interface TimelineInput {
  readonly schemaVersion: 1;
  readonly renderVersion: string;
  readonly compositionId: "TimelineV1";
  /** Absent only on jobs admitted before US-315; those keep their original output settings. */
  readonly profile?: RenderProfile;
  /** Platform loudness (US-314). Absent means that the mix keeps the levels of the timeline. */
  readonly loudness?: LoudnessTarget;
  readonly correlationId: string;
  readonly props: {
    timeline: TimelineSnapshot;
    background: string;
    captionStyle: {
      color: string;
      background: string;
      fontSize: number;
      direction: "auto" | "ltr" | "rtl";
    };
    components: ComponentBinding[];
  };
}
export type RenderInput = FixtureInput | TimelineInput;
/** Silent US-128 picture proxy of a source. */
export interface CompositionProxy {
  readonly name: string;
  /** Constant rate of the original. Absent when it is variable or the host does not know it. */
  readonly sourceFrameRate?: { readonly numerator: number; readonly denominator: number };
}
/** What the composition needs to know about one source. The media source turns names into URLs. */
export interface CompositionAsset {
  readonly sourceId: string;
  readonly kind: SourceSnapshot["kind"];
  readonly name: string;
  readonly proxy?: CompositionProxy;
}
/** One font file and the characters that it draws. The media source turns its name into a URL. */
export interface TextFace {
  readonly name: string;
  /** A CSS `unicode-range` value. */
  readonly unicodeRange: string;
}
/** The faces of each kind of text, best first. A character outside them uses the installed fonts. */
export type TextFaces = Readonly<Record<"captions" | "titles", readonly TextFace[]>> & {
  /** Components that ask for their own fonts (US-401), by `name@version`. */
  readonly components?: Readonly<Record<string, readonly TextFace[]>>;
};
