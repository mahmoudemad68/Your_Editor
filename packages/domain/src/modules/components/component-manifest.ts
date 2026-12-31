/** What a visual component says about itself (US-401). `packages/components` validates it. */

/** The creativity level of a run decides by category which components it may use (US-410). */
export const COMPONENT_CATEGORIES = Object.freeze([
  "text",
  "lower_third",
  "callout",
  "progress",
  "title",
  "transition",
  "layout",
  "background",
] as const);
export type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number];

/** Where the code of a component comes from: this repository, a third party, or a model (US-503). */
export const COMPONENT_SOURCES = Object.freeze(["builtin", "external", "generated"] as const);
export type ComponentSource = (typeof COMPONENT_SOURCES)[number];

/** `trusted` code was reviewed like the rest of this repository. Only that runs in the renderer. */
export const COMPONENT_TRUST_LEVELS = Object.freeze(["trusted", "untrusted"] as const);
export type ComponentTrustLevel = (typeof COMPONENT_TRUST_LEVELS)[number];

export const COMPONENT_ASPECT_RATIOS = Object.freeze(["16:9", "9:16", "1:1"] as const);
export type ComponentAspectRatio = (typeof COMPONENT_ASPECT_RATIOS)[number];

export interface ComponentManifestV1 {
  readonly schemaVersion: "1.0.0";
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: ComponentCategory;
  /** Closed JSON Schema of the props, derived from the Zod schema of the component. */
  readonly propsSchema: Readonly<Record<string, unknown>>;
  /** Integer microseconds (ADR-008). Checked when an instance is added, not after a later cut. */
  readonly duration: {
    readonly minimumUs: string;
    readonly maximumUs: string;
    readonly defaultUs: string;
  };
  readonly aspectRatios: readonly ComponentAspectRatio[];
  /** Default fonts of the registry, best first. The font role `titles` of a project wins. */
  readonly requiredFonts: readonly string[];
  readonly tags: readonly string[];
  readonly source: ComponentSource;
  readonly trustLevel: ComponentTrustLevel;
  /** Example props, and the time in the instance that shows the component at its best. */
  readonly preview: { readonly props: Readonly<Record<string, unknown>>; readonly atUs: string };
}

/** The supported ratio of a frame, or null when it has another one. */
export function componentAspectRatio(frame: {
  readonly width: number;
  readonly height: number;
}): ComponentAspectRatio | null {
  return (
    COMPONENT_ASPECT_RATIOS.find((ratio) => {
      const [width, height] = ratio.split(":").map(Number) as [number, number];
      return frame.width * height === frame.height * width;
    }) ?? null
  );
}
