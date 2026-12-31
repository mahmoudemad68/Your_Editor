/** The manifest of a component. The Zod schemas are the only definition: `ComponentManifestV1Schema`
 * checks a manifest, and the props schema of a component gives its JSON Schema and its types. */
import {
  COMPONENT_ASPECT_RATIOS,
  COMPONENT_CATEGORIES,
  COMPONENT_LIMITS,
  COMPONENT_SOURCES,
  COMPONENT_TRUST_LEVELS,
  isDefaultFont,
  type ComponentManifestV1,
} from "@editagent/domain";
import { z } from "zod";
import { propsProblems, propsSchemaProblems } from "./props.js";

const microseconds = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const unique = (values: readonly unknown[]) => new Set(values).size === values.length;
export const ComponentManifestV1Schema = z
  .strictObject({
    schemaVersion: z.literal("1.0.0"),
    name: z
      .string()
      .max(COMPONENT_LIMITS.nameLength)
      .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
    version: z.string().regex(/^(0|[1-9][0-9]{0,3})(\.(0|[1-9][0-9]{0,3})){2}$/),
    description: z.string().min(1).max(500).regex(/\S/),
    category: z.enum(COMPONENT_CATEGORIES),
    propsSchema: z.record(z.string(), z.unknown()),
    duration: z.strictObject({
      minimumUs: microseconds,
      maximumUs: microseconds,
      defaultUs: microseconds,
    }),
    aspectRatios: z.array(z.enum(COMPONENT_ASPECT_RATIOS)).min(1).max(3).refine(unique),
    requiredFonts: z
      .array(
        z.string().max(36).refine(isDefaultFont, "The font registry has no such default font."),
      )
      .max(4)
      .refine(unique),
    tags: z
      .array(
        z
          .string()
          .max(32)
          .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
      )
      .max(16)
      .refine(unique),
    source: z.enum(COMPONENT_SOURCES),
    trustLevel: z.enum(COMPONENT_TRUST_LEVELS),
    preview: z.strictObject({ props: z.record(z.string(), z.unknown()), atUs: microseconds }),
  })
  .superRefine((manifest, context) => {
    const { minimumUs, maximumUs, defaultUs } = manifest.duration,
      refuse = (path: string[], message: string) =>
        context.addIssue({ code: "custom", path, message });
    if (
      BigInt(minimumUs) < 1n ||
      BigInt(minimumUs) > BigInt(defaultUs) ||
      BigInt(defaultUs) > BigInt(maximumUs)
    )
      refuse(["duration"], "The durations have to be positive and in order.");
    if (BigInt(manifest.preview.atUs) >= BigInt(defaultUs))
      refuse(["preview", "atUs"], "The preview has to lie in the default duration.");
    // Only code of this repository was reviewed.
    if (manifest.trustLevel === "trusted" && manifest.source !== "builtin")
      refuse(["trustLevel"], "Only a built-in component can be trusted.");
    for (const problem of propsSchemaProblems(manifest.propsSchema))
      refuse(["propsSchema"], problem);
  }) satisfies z.ZodType<ComponentManifestV1>;
/** For readers without Zod. The rules between fields are only in the Zod schema. */
export const componentManifestV1JsonSchema = z.toJSONSchema(ComponentManifestV1Schema);

/** A manifest with the schema that checks its props. */
export interface ComponentDefinition<Props extends z.ZodType = z.ZodType> {
  readonly manifest: ComponentManifestV1;
  readonly props: Props;
}
export type PropsOf<Definition extends ComponentDefinition> = z.infer<Definition["props"]>;

export class ComponentManifestError extends Error {
  constructor(name: string, problems: readonly string[]) {
    super(`Invalid component manifest ${name}: ${problems.join("; ")}`);
    this.name = "ComponentManifestError";
  }
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
/** Checks a complete manifest against its props schema and returns a frozen copy. */
export function checkedManifest({ manifest, props }: ComponentDefinition): ComponentManifestV1 {
  const parsed = ComponentManifestV1Schema.safeParse(manifest);
  if (!parsed.success)
    throw new ComponentManifestError(
      String(manifest?.name),
      parsed.error.issues.map((issue) => `/${issue.path.join("/")} ${issue.message}`),
    );
  const name = `${parsed.data.name}@${parsed.data.version}`;
  if (JSON.stringify(parsed.data.propsSchema) !== JSON.stringify(propsJsonSchema(props)))
    throw new ComponentManifestError(name, ["/propsSchema is not the one of the props"]);
  const preview = propsProblems(props, parsed.data.preview.props);
  if (preview.length)
    throw new ComponentManifestError(
      name,
      preview.map(({ field, rule }) => `/preview/props${field} ${rule}`),
    );
  return freeze(structuredClone(parsed.data));
}
function propsJsonSchema(props: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(props);
  return schema;
}
type Written<Props extends z.ZodType> = Omit<
  ComponentManifestV1,
  "schemaVersion" | "propsSchema" | "source" | "trustLevel" | "preview"
> & {
  readonly props: Props;
  readonly preview: { readonly props: z.input<Props>; readonly atUs: string };
};
/** The usual lengths of a transition. The timeline also limits it to half of the shorter clip. */
export const TRANSITION_DURATION = {
  minimumUs: "200000",
  maximumUs: "2000000",
  defaultUs: "500000",
} as const;

/** The manifest of a component of this repository. */
export function defineComponent<Props extends z.ZodType>({
  props,
  ...written
}: Written<Props>): ComponentDefinition<Props> {
  return {
    props,
    manifest: {
      ...written,
      schemaVersion: "1.0.0",
      propsSchema: propsJsonSchema(props),
      source: "builtin",
      trustLevel: "trusted",
      preview: written.preview as ComponentManifestV1["preview"],
    },
  };
}
