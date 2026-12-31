import Ajv, { type ErrorObject } from "ajv/dist/2020.js";
import {
  renderJobSchema,
  projectSchema,
  projectV1_1Schema,
  projectV1_3Schema,
  projectV1_4Schema,
  audioMixV1Schema,
  projectV1_5Schema,
  projectV1_6Schema,
  projectV1_7Schema,
  projectV1_8Schema,
  projectV1_9Schema,
  componentInstanceV1Schema,
  reframeV1Schema,
  zoomV1Schema,
} from "@editagent/schemas";
import { uuidV7 } from "@editagent/domain";
import {
  builtinComponents,
  type ComponentReference,
  type PropsProblem,
} from "@editagent/components";
import { PermanentJobError } from "@editagent/job-queue";
import type { RenderInput, RenderProgress, TimelineInput } from "../application/ports.js";
import { mapTimeline, compositionTiming } from "@editagent/composition";
import { outputTiming } from "../application/render-profile.js";
let validator: ReturnType<Ajv["compile"]> | undefined;
/** Public classification stays permanent and sanitized; the typed cause is internal only. */
class RenderContractError extends PermanentJobError {
  declare readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    Object.defineProperty(this, "cause", { value: cause, enumerable: false });
  }
}
export class TimelineRenderContractError extends RenderContractError {
  constructor(cause: unknown) {
    super("Invalid timeline render contract.", cause);
  }
}
/** The internal cause when the JSON schema refuses an input: what it refused, by JSON pointer. It
 * never holds a value of the caller or a name that neither the schema nor a manifest has. */
export class RenderSchemaError extends Error {
  constructor(readonly problems: readonly PropsProblem[]) {
    super(`Refused by the render schema: ${problems.map((p) => `${p.field} (${p.rule})`).join()}`);
    this.name = "RenderSchemaError";
  }
}
const UNKNOWN_PROPERTY = "[unknown-property]";
/** The names of a path in the props of a component, as far as its manifest has them. The schema of
 * the timeline allows any name there, so the others are data of the caller. */
function knownPropPath(
  component: ComponentReference | undefined,
  names: readonly string[],
): string[] {
  const known: string[] = [];
  let schema = component && builtinComponents.find(component)?.propsSchema;
  for (const name of names) {
    const { items, properties } = (schema ?? {}) as Record<string, Record<string, object>>,
      child = items ?? (properties && Object.hasOwn(properties, name) ? properties[name] : null);
    if (!child) return [...known, UNKNOWN_PROPERTY];
    known.push(name);
    schema = child as typeof schema;
  }
  return known;
}
/** The component on the timeline at this path: an instance of its own, or the one of a transition. */
function componentAt(input: RenderInput, path: readonly string[]): ComponentReference | undefined {
  const { timeline } = (input as TimelineInput).props,
    [, , list, first, , second] = path;
  if (list === "componentsV1") return timeline.componentsV1?.[Number(first)];
  const transition = timeline.tracks[Number(first)]?.transitions[Number(second)];
  return transition?.kind === "component" ? transition.component : undefined;
}
/** The errors that say what is wrong with an input. Ajv reports every branch that it tried: the other
 * composition, each older version of the timeline and each kind of prop. Only the branch that the
 * input belongs to gets as far as the wrong value, so the deepest errors are the ones of that. */
function schemaProblems(value: unknown, errors: readonly ErrorObject[]): PropsProblem[] {
  const input = value as RenderInput,
    composition = `#/oneOf/${input?.compositionId === "TimelineV1" ? 1 : 0}/`,
    depth = ({ instancePath }: ErrorObject) => instancePath.split("/").length;
  let found = errors.filter(
    ({ keyword, instancePath, schemaPath }) =>
      // `contains` only tells two versions of the timeline apart.
      keyword !== "oneOf" &&
      keyword !== "contains" &&
      // Both compositions can refuse the input itself.
      (instancePath !== "" || schemaPath.startsWith(composition)),
  );
  const deepest = found.reduce((most, error) => Math.max(most, depth(error)), 0);
  found = found.filter((error) => depth(error) === deepest);
  // A text that is too long is also no number, no list and so on.
  if (found.some(({ keyword }) => keyword !== "type"))
    found = found.filter(({ keyword }) => keyword !== "type");
  const problems = found.map(({ instancePath, keyword, params, propertyName }) => {
    let path = instancePath.split("/").slice(1);
    if (keyword === "required") path.push(params.missingProperty as string);
    else if (/^(additionalProperties|propertyNames)$/.test(keyword) || propertyName !== undefined)
      path.push(UNKNOWN_PROPERTY);
    // The timeline has props only in its components.
    const props = path[1] === "timeline" ? path.indexOf("props", 2) : -1;
    if (props > 0)
      path = [
        ...path.slice(0, props + 1),
        ...knownPropPath(componentAt(input, path.slice(0, props)), path.slice(props + 1)),
      ];
    return { field: `/${path.join("/")}`, rule: keyword };
  });
  return [...new Map(problems.map((p) => [`${p.field} ${p.rule}`, p])).values()].slice(0, 8);
}
function renderValidator() {
  return (validator ??= new Ajv({ strict: true, strictRequired: false, allErrors: false })
    .addSchema([
      projectSchema,
      projectV1_1Schema,
      projectV1_3Schema,
      projectV1_4Schema,
      audioMixV1Schema,
      projectV1_5Schema,
      projectV1_6Schema,
      projectV1_7Schema,
      projectV1_8Schema,
      projectV1_9Schema,
      componentInstanceV1Schema,
      reframeV1Schema,
      zoomV1Schema,
    ])
    .compile(renderJobSchema));
}
export function parseRenderInput(value: unknown): RenderInput {
  const validate = renderValidator();
  if (!validate(value))
    throw new RenderContractError(
      "Invalid render contract.",
      new RenderSchemaError(schemaProblems(value, validate.errors ?? [])),
    );
  const p = value as RenderInput;
  const t = compositionTiming(p);
  const fps = t.frameRate.numerator / t.frameRate.denominator;
  if (
    fps < 1 ||
    fps > 60 ||
    t.durationInFrames / fps > 1800 ||
    t.width * t.height > 8294400 ||
    (p.compositionId === "FixtureV1" && !wellFormed(p.props.title))
  )
    throw new PermanentJobError("Render admission limits exceeded.");
  if (p.compositionId === "TimelineV1") {
    try {
      mapTimeline(p);
      outputTiming(p);
      if (p.props.components.some((b) => b.type === "title-v1" && !wellFormed(b.props.text)))
        throw new Error("Ill-formed title.");
    } catch (cause) {
      throw new TimelineRenderContractError(cause);
    }
  }
  return structuredClone(p);
}
export function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const n = value.charCodeAt(i);
    if (n >= 0xd800 && n <= 0xdbff) {
      const b = value.charCodeAt(++i);
      if (!(b >= 0xdc00 && b <= 0xdfff)) return false;
    } else if (n >= 0xdc00 && n <= 0xdfff) return false;
  }
  return true;
}
export function outputKey(version: string, project: string, job: string): string {
  if (!/^[a-f0-9]{64}$/.test(version)) throw new PermanentJobError("Invalid render identity.");
  return `renders/${version}/${uuidV7(project)}/${uuidV7(job)}.mp4`;
}
export function progressPercentage(p: RenderProgress, previous = 0): number {
  if (
    !Number.isSafeInteger(p.totalFrames) ||
    p.totalFrames < 1 ||
    !Number.isFinite(p.renderedFrames) ||
    !Number.isFinite(p.encodedFrames)
  )
    throw new Error("Invalid renderer progress.");
  return Math.max(
    previous,
    Math.min(95, Math.max(0, Math.floor((p.renderedFrames * 95) / p.totalFrames))),
  );
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const d = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(d)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(d[k]))
      .join(",") +
    "}"
  );
}
