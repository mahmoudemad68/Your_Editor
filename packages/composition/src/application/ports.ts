/** Inputs of the shared composition. No browser, queue, SQL or object-storage types. */
import type { RenderProfile, SourceSnapshot, TimelineSnapshot } from "@editagent/domain";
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
/** What the composition needs to know about one source. The media source turns names into URLs. */
export interface CompositionAsset {
  readonly sourceId: string;
  readonly kind: SourceSnapshot["kind"];
  readonly name: string;
  readonly audioPresent: boolean;
  /** Silent US-128 picture proxy of the same source. */
  readonly proxy?: { readonly name: string };
}
