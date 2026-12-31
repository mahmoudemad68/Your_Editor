/** A registered component with its props, as a timeline keeps it (US-401). Graphics clips name it by
 * ID, so the two halves of a split clip still show the same instance. Whether the component exists
 * and accepts the props is checked by the component registry, not here. */
import { DomainError } from "../../kernel/error.js";
import { componentId } from "../../kernel/id.js";
import { canonical, numeric, object, text } from "./validation.js";

export const MAX_TIMELINE_COMPONENTS = 128;
export const COMPONENT_LIMITS = Object.freeze({
  nameLength: 40,
  props: 32,
  propsDepth: 4,
  propsValues: 256,
  textLength: 1000,
});
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION = /^(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}$/;
const PROPERTY = /^[a-z][A-Za-z0-9]{0,31}$/;

export type ComponentProp =
  string | number | boolean | readonly ComponentProp[] | { readonly [name: string]: ComponentProp };
/** Which component draws, and with which props. */
export interface ComponentReferenceV1 {
  readonly name: string;
  readonly version: string;
  readonly props: { readonly [name: string]: ComponentProp };
}
export interface ComponentInstanceV1 extends ComponentReferenceV1 {
  readonly id: string;
}

export function componentName(value: unknown): string {
  const name = text(value);
  if (name.length > COMPONENT_LIMITS.nameLength || !NAME.test(name))
    throw new DomainError("Unsupported component name.");
  return name;
}
export function componentVersion(value: unknown): string {
  const version = text(value);
  if (!VERSION.test(version)) throw new DomainError("Unsupported component version.");
  return version;
}
/** Bounded plain data. Nothing in it can be code, and the renderer never reads a prop as code. */
function componentProps(value: unknown): ComponentReferenceV1["props"] {
  let values = 0;
  const visit = (item: unknown, depth: number): void => {
    if (++values > COMPONENT_LIMITS.propsValues || depth > COMPONENT_LIMITS.propsDepth)
      throw new DomainError("Component props exceed their explicit bound.");
    if (typeof item === "boolean") return;
    if (typeof item === "number") {
      numeric(item, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      return;
    }
    if (typeof item === "string") {
      if (text(item).length > COMPONENT_LIMITS.textLength)
        throw new DomainError("Component text exceeds its explicit bound.");
      return;
    }
    if (Array.isArray(item)) {
      // `length`, because a hole in the list is no value and `forEach` would skip it.
      for (let i = 0; i < item.length; i++) visit(item[i], depth + 1);
      return;
    }
    const names = item && typeof item === "object" ? Object.keys(item) : [];
    if (names.length > COMPONENT_LIMITS.props || names.some((name) => !PROPERTY.test(name)))
      throw new DomainError("Unsupported component property.");
    for (const child of Object.values(object(item, names))) visit(child, depth + 1);
  };
  object(value, value && typeof value === "object" ? Object.keys(value) : []);
  visit(value, 0);
  // Sorted, because PostgreSQL gives the keys of a stored document back in its own order.
  return canonical(value) as ComponentReferenceV1["props"];
}
/** Reads the three fields. The caller has checked that there are no others. */
export function restoreComponentReference(d: Record<string, unknown>): ComponentReferenceV1 {
  return {
    name: componentName(d.name),
    version: componentVersion(d.version),
    props: componentProps(d.props),
  };
}
export function restoreComponentInstance(value: unknown): ComponentInstanceV1 {
  const d = object(value, ["id", "name", "version", "props"]);
  return { id: componentId(text(d.id)), ...restoreComponentReference(d) };
}
