import type { ComponentCategory, ComponentManifestV1 } from "@editagent/domain";
import { checkedManifest, type ComponentDefinition } from "./manifest.js";
import { displayTexts, propsProblems, type PropsProblem } from "./props.js";

export type ComponentErrorCode =
  "duplicate_component" | "unknown_component" | "untrusted_component" | "invalid_component_props";
export class ComponentError extends Error {
  constructor(
    readonly code: ComponentErrorCode,
    message: string,
    /** For `invalid_component_props`: every refused prop, by field. */
    readonly problems: readonly PropsProblem[] = [],
  ) {
    super(message);
    this.name = "ComponentError";
  }
}
export interface ComponentReference {
  readonly name: string;
  readonly version: string;
}
export const componentKey = ({ name, version }: ComponentReference) => `${name}@${version}`;

/** The components of one process, by exact name and version. */
export class ComponentRegistry {
  private readonly components = new Map<string, ComponentDefinition>();
  constructor(definitions: readonly ComponentDefinition[] = []) {
    for (const definition of definitions) this.add(definition);
  }
  add(definition: ComponentDefinition): this {
    const manifest = checkedManifest(definition),
      key = componentKey(manifest);
    // An external or generated component needs its own review and sandbox (EP-25). Until those exist
    // its manifest is valid, but no registry takes it, so nothing can list, place or render it.
    if (manifest.source !== "builtin" || manifest.trustLevel !== "trusted")
      throw new ComponentError("untrusted_component", `Component ${key} is not trusted.`);
    if (this.components.has(key))
      throw new ComponentError("duplicate_component", `Component ${key} exists already.`);
    this.components.set(key, Object.freeze({ manifest, props: definition.props }));
    return this;
  }
  list(category?: ComponentCategory): readonly ComponentManifestV1[] {
    return [...this.components.values()]
      .map(({ manifest }) => manifest)
      .filter((manifest) => category === undefined || manifest.category === category)
      .sort((a, b) => componentKey(a).localeCompare(componentKey(b), "en"));
  }
  find(reference: ComponentReference): ComponentManifestV1 | null {
    return this.components.get(componentKey(reference))?.manifest ?? null;
  }
  /** The problems of props, by field. Empty means that the component accepts them. */
  check(reference: ComponentReference, props: unknown): readonly PropsProblem[] {
    return propsProblems(this.lookup(reference).props, props);
  }
  require(reference: ComponentReference, props: unknown): void {
    const problems = this.check(reference, props);
    if (problems.length)
      throw new ComponentError(
        "invalid_component_props",
        `Invalid props of ${componentKey(reference)}: ${problems
          .map(({ field, rule }) => `${field} (${rule})`)
          .join(", ")}`,
        problems,
      );
  }
  /** Every text that an instance with valid props draws. */
  texts(reference: ComponentReference, props: unknown): readonly string[] {
    return displayTexts(this.lookup(reference).manifest.propsSchema, props);
  }
  private lookup(reference: ComponentReference): ComponentDefinition {
    const found = this.components.get(componentKey(reference));
    if (!found)
      throw new ComponentError("unknown_component", "The component is not in the registry.");
    return found;
  }
}
