/** What the props of a component may be. The schema is a closed list of kinds, so the same props can
 * be offered to a model, checked before a render and searched for the text that they put on screen. */
import { COMPONENT_LIMITS, hasHiddenText, hasVisibleText } from "@editagent/domain";
import { z } from "zod";

type JsonSchema = Readonly<Record<string, unknown>>;
const hex = "[0-9a-fA-F]".repeat(6);
const COLOR = `^#${hex}$`;

/** `#rrggbb`. */
export const color = () => z.string().length(7).regex(new RegExp(COLOR));
/** Text that the component draws as it is. Every string that is not a color or a choice has to be one. */
export const displayText = (maximumLength: number) =>
  z
    .string()
    .min(1)
    .max(maximumLength)
    .refine(
      // `u` reads a whole surrogate pair as one character, so only half of one is left in \p{Cs}.
      (text) =>
        hasVisibleText(text) && !hasHiddenText(text) && !/(?![\n\t])[\p{Cc}\p{Cs}]/u.test(text),
      "Text has to be visible, without control or hidden characters.",
    );

const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  object: ["properties", "required", "additionalProperties"],
  array: ["items", "minItems", "maxItems"],
  string: ["minLength", "maxLength", "pattern", "enum", "const"],
  number: ["minimum", "maximum"],
  integer: ["minimum", "maximum"],
  boolean: [],
};
const bounded = (value: unknown, maximum: number) =>
  typeof value === "number" && value >= 0 && value <= maximum;

/** Why a schema is outside the closed list, by path. Empty means that it is inside. */
export function propsSchemaProblems(schema: JsonSchema): readonly string[] {
  const problems: string[] = [];
  const visit = (node: JsonSchema, path: string, depth: number): void => {
    const refuse = (why: string) => problems.push(`${path || "/"}: ${why}`);
    const { type, description: _description, ...keywords } = node,
      allowed = typeof type === "string" && Object.hasOwn(KEYWORDS, type) ? KEYWORDS[type]! : null;
    if (!allowed || Object.keys(keywords).some((key) => !allowed.includes(key)))
      return void refuse("unsupported type or keyword");
    if (depth > COMPONENT_LIMITS.propsDepth) return void refuse("too deep");
    if (type === "object") {
      const properties = Object.entries((node.properties ?? {}) as Record<string, JsonSchema>);
      if (node.additionalProperties !== false) refuse("objects must be closed");
      if (properties.length > COMPONENT_LIMITS.props) refuse("too many properties");
      for (const [name, child] of properties) {
        if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(name)) refuse("unsupported property name");
        visit(child, `${path}/${name}`, depth + 1);
      }
    } else if (type === "array") {
      if (!bounded(node.maxItems, 64)) refuse("lists need a maximum length of at most 64");
      if (!node.items) refuse("lists need an item type");
      else visit(node.items as JsonSchema, `${path}/*`, depth + 1);
    } else if (type === "string") {
      const choice = node.enum !== undefined || node.const !== undefined;
      if (node.pattern !== undefined && node.pattern !== COLOR) refuse("unsupported pattern");
      if (!choice && !bounded(node.maxLength, COMPONENT_LIMITS.textLength))
        refuse("text needs a maximum length");
    } else if (type !== "boolean")
      if (
        ![node.minimum, node.maximum].every(
          (n) => typeof n === "number" && Math.abs(n) < Number.MAX_SAFE_INTEGER,
        )
      )
        refuse("numbers need a minimum and a maximum");
  };
  if (schema.type !== "object") return ["/: props must be an object"];
  visit(schema, "", 0);
  return problems;
}

/** Every text that valid props put on screen, in the order of the schema. */
export function displayTexts(schema: JsonSchema, value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (schema.type === "object")
    return Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>).flatMap(
      ([name, child]) => displayTexts(child, (value as Record<string, unknown>)[name]),
    );
  if (schema.type === "array")
    return (value as readonly unknown[]).flatMap((item) =>
      displayTexts(schema.items as JsonSchema, item),
    );
  return schema.type === "string" &&
    schema.enum === undefined &&
    schema.const === undefined &&
    schema.pattern === undefined
    ? [value as string]
    : [];
}

export interface PropsProblem {
  /** JSON pointer of the prop. It never holds a name that the manifest does not have. */
  readonly field: string;
  readonly rule: string;
}
/** The problems of props, named by field. The values are never repeated: they are caller data. */
export function propsProblems(schema: z.ZodType, value: unknown): readonly PropsProblem[] {
  const result = schema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.slice(0, 32).map((issue) => {
    const path = issue.path.map(String);
    if (issue.code === "unrecognized_keys") path.push("[unknown-property]");
    return { field: `/${path.join("/")}`, rule: issue.code };
  });
}
