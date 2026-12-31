import {
  createElement,
  type ComponentType,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import type { ComponentDefinition, PropsOf } from "./manifest.js";
import {
  ComponentError,
  ComponentRegistry,
  componentKey,
  type ComponentReference,
} from "./registry.js";

/** What a component gets to draw one frame. It has to draw the same picture for the same values, so
 * it uses `frame` and never a clock, an unseeded random number or a loaded resource. */
export interface ComponentFrame {
  /** Frame inside the clip, from 0. After a split, each half plays the component from its start. */
  readonly frame: number;
  readonly durationInFrames: number;
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  /** Pixels of the composition. The output can be smaller, so the video config is not the place to
   * read a size from. */
  readonly width: number;
  readonly height: number;
  /** Draws text with its emoji. Every text of the props goes through it, exactly as given: the fonts
   * are planned from those characters. */
  readonly Text: ComponentType<{ readonly text: string }>;
  /** The planned font of the text. */
  readonly textStyle: CSSProperties;
  /** Only in a transition: the finished pictures of the clip before and after the cut, each as large
   * as the frame. They are ready to draw, and the component only moves, mixes or covers them. */
  readonly from?: ReactNode;
  readonly to?: ReactNode;
}
export type ComponentRenderProps<Props> = ComponentFrame & { readonly props: Props };
/** The type of the default export of a `component.tsx`. */
export type ComponentImplementation<Definition extends ComponentDefinition> = ComponentType<
  ComponentRenderProps<PropsOf<Definition>>
>;
export interface ComponentPlugin<Definition extends ComponentDefinition = ComponentDefinition> {
  readonly definition: Definition;
  readonly component: ComponentImplementation<Definition>;
}
/** How far a transition is in this frame, between 0 and 1 and never one of them: before its first
 * frame only the old clip is on the screen, and after its last frame only the new one. */
export const transitionProgress = ({
  frame,
  durationInFrames,
}: Pick<ComponentFrame, "frame" | "durationInFrames">): number => (frame + 0.5) / durationInFrames;
/** The same way with a slow start and a slow end. */
export const smooth = (progress: number): number => progress * progress * (3 - 2 * progress);

/** Keeps the props of a component and its manifest together. The registry checks them as one. */
export const componentPlugin = <Definition extends ComponentDefinition>(
  definition: Definition,
  component: ComponentImplementation<Definition>,
): ComponentPlugin => ({ definition, component: component as ComponentPlugin["component"] });

/** Creates the element of a component by its name and version. It takes only what a registry takes,
 * so an external or generated component is refused here too. The props were checked before. */
export class ComponentFactory {
  private readonly components = new Map<string, ComponentPlugin["component"]>();
  constructor(plugins: readonly ComponentPlugin[]) {
    const registry = new ComponentRegistry();
    for (const { definition, component } of plugins) {
      registry.add(definition);
      this.components.set(componentKey(definition.manifest), component);
    }
  }
  create(
    instance: ComponentReference & { readonly props: unknown },
    frame: ComponentFrame,
  ): ReactElement {
    const component = this.components.get(componentKey(instance));
    if (!component)
      throw new ComponentError("unknown_component", "The component is not in the factory.");
    return createElement(component, { ...frame, props: instance.props });
  }
}
