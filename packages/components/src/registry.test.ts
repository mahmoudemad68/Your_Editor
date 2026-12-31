import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import {
  ComponentError,
  ComponentManifestError,
  ComponentRegistry,
  builtinComponents,
  color,
  componentManifestV1JsonSchema,
  defineComponent,
  displayText,
  displayTexts,
  propsSchemaProblems,
  type ComponentDefinition,
} from "./index.js";
import type { ComponentManifestV1 } from "@editagent/domain";

const note = (change: object = {}, props: z.ZodType = z.strictObject({ text: displayText(20) })) =>
  defineComponent({
    name: "note",
    version: "1.0.0",
    description: "A note.",
    category: "text",
    props,
    duration: { minimumUs: "1000000", maximumUs: "5000000", defaultUs: "2000000" },
    aspectRatios: ["16:9"],
    requiredFonts: ["cairo"],
    tags: ["note"],
    preview: { props: { text: "Hello" }, atUs: "0" },
    ...change,
  } as never) as ComponentDefinition;
const withManifest = (change: Partial<ComponentManifestV1>): ComponentDefinition => {
  const definition = note();
  return { ...definition, manifest: { ...definition.manifest, ...change } };
};

test("the built-in components are registered from their folders", () => {
  assert.deepEqual(
    builtinComponents.list().map(({ name, version, category }) => [name, version, category]),
    [
      ["animated-text", "1.0.0", "text"],
      ["callout", "1.0.0", "callout"],
      ["keyword-pop", "1.0.0", "text"],
      ["lower-third", "1.0.0", "lower_third"],
      ["progress-bar", "1.0.0", "progress"],
      ["solid", "1.0.0", "background"],
      ["title-animation", "1.0.0", "title"],
      ["title", "1.0.0", "title"],
    ],
  );
  assert.equal(builtinComponents.list("title").length, 2);
  assert.equal(builtinComponents.list("transition").length, 0);
  assert.throws(() => {
    (builtinComponents.list()[0] as { name: string }).name = "changed";
  }, TypeError);
});

test("versions live next to each other, and one identity exists once", () => {
  const registry = new ComponentRegistry([note(), note({ version: "1.1.0" })]);
  assert.equal(registry.list().length, 2);
  assert.throws(
    () => registry.add(note()),
    (error: unknown) => error instanceof ComponentError && error.code === "duplicate_component",
  );
  for (const [name, version] of [
    ["note", "1.0"],
    ["note", "2.0.0"],
    ["constructor", "1.0.0"],
  ] as const) {
    assert.equal(registry.find({ name, version }), null);
    assert.throws(
      () => registry.check({ name, version }, {}),
      (error: unknown) => error instanceof ComponentError && error.code === "unknown_component",
    );
  }
});

test("only trusted code of this repository is registered", () => {
  const refused = (change: Partial<ComponentManifestV1>, expected: RegExp) =>
    assert.throws(() => new ComponentRegistry([withManifest(change)]), expected);
  // Valid manifests, for the sandbox of EP-25. This registry does not take them.
  for (const source of ["external", "generated"] as const)
    refused({ source, trustLevel: "untrusted" }, /not trusted/);
  refused({ trustLevel: "untrusted" }, /not trusted/);
  // Nothing else can call itself trusted.
  for (const source of ["external", "generated"] as const)
    refused({ source, trustLevel: "trusted" }, /Only a built-in component can be trusted/);
});

test("an invalid manifest names its field", () => {
  for (const [change, field] of [
    [{ schemaVersion: "2.0.0" }, "/schemaVersion"],
    [{ name: "../note" }, "/name"],
    [{ name: "Note" }, "/name"],
    [{ version: "^1.0.0" }, "/version"],
    [{ category: "banner" }, "/category"],
    [{ requiredFonts: ["comic-sans"] }, "/requiredFonts/0"],
    [{ requiredFonts: ["https://example.com/a.ttf"] }, "/requiredFonts/0"],
    [{ aspectRatios: [] }, "/aspectRatios"],
    [{ aspectRatios: ["4:3"] }, "/aspectRatios/0"],
    [{ duration: { minimumUs: "2", maximumUs: "1", defaultUs: "2" } }, "/duration"],
    [{ duration: { minimumUs: 1, maximumUs: "5", defaultUs: "2" } }, "/duration/minimumUs"],
    [{ preview: { props: { text: "Hello" }, atUs: "2000000" } }, "/preview/atUs"],
    [{ preview: { props: { text: 5 }, atUs: "0" } }, "/preview/props/text"],
    [{ propsSchema: { type: "object" } }, "/propsSchema"],
    [{ entryPoint: "https://example.com/note.js" }, "/"],
  ] as const)
    assert.throws(
      () => new ComponentRegistry([withManifest(change as never)]),
      (error: unknown) => {
        assert.ok(error instanceof ComponentManifestError);
        assert.ok(error.message.includes(`${field} `), `${field}: ${error.message}`);
        return true;
      },
    );
});

test("the props of a component are closed and bounded", () => {
  const problems = (shape: z.ZodRawShape) =>
    propsSchemaProblems(note({}, z.strictObject(shape)).manifest.propsSchema);
  assert.deepEqual(
    problems({
      text: displayText(1000),
      color: color(),
      side: z.enum(["left", "right"]),
      size: z.int().min(1).max(10),
      ratio: z.number().min(0).max(1).optional(),
      bold: z.boolean(),
      items: z.array(z.strictObject({ label: displayText(20) })).max(8),
    }),
    [],
  );
  for (const shape of [
    { text: z.string() },
    { text: z.string().max(1001) },
    { link: z.url().max(100) },
    { path: z.string().max(100).regex(/^\/.*/) },
    { size: z.number() },
    { size: z.number().min(0) },
    { items: z.array(z.boolean()) },
    { anything: z.unknown() },
    { either: z.union([z.boolean(), z.string().max(3)]) },
    { open: z.looseObject({}) },
    { "data-x": z.boolean() },
  ])
    assert.notDeepEqual(problems(shape as z.ZodRawShape), [], Object.keys(shape)[0]);
  assert.deepEqual(propsSchemaProblems(note({}, z.boolean()).manifest.propsSchema), [
    "/: props must be an object",
  ]);
});

test("AC2: refused props are named by field, without the value or a name of the caller", () => {
  const registry = new ComponentRegistry([
      note(
        {},
        z.strictObject({
          text: displayText(20),
          items: z
            .array(z.strictObject({ label: displayText(5) }))
            .max(2)
            .optional(),
        }),
      ),
    ]),
    reference = { name: "note", version: "1.0.0" },
    fields = (props: unknown) => registry.check(reference, props).map(({ field }) => field);
  assert.deepEqual(fields({ text: "مرحبا 👋" }), []);
  assert.deepEqual(fields({}), ["/text"]);
  assert.deepEqual(fields({ text: "a", items: [{ label: "ok" }, { label: "too long" }] }), [
    "/items/1/label",
  ]);
  assert.deepEqual(fields({ text: "a", "secret-name": 1 }), ["/[unknown-property]"]);
  assert.deepEqual(fields(null), ["/"]);
  assert.throws(
    () => registry.require(reference, { text: "x".repeat(21), "secret-name": "secret-value" }),
    (error: unknown) => {
      assert.ok(error instanceof ComponentError);
      assert.equal(error.code, "invalid_component_props");
      assert.match(error.message, /note@1\.0\.0: \/text /);
      assert.ok(!error.message.includes("secret"));
      return true;
    },
  );
});

test("display text is visible, well-formed and hides nothing", () => {
  const accepts = (text: string) => displayText(100).safeParse(text).success;
  for (const text of ["Hello", "سطر\nثان", "a\tb", "👩‍💻", "نص ١٢٣"]) assert.ok(accepts(text), text);
  for (const text of ["", "   ", "​", "a‮b", "a\u0000", "a\u001b[0m", "\ud800", "a\udc00"])
    assert.ok(!accepts(text), JSON.stringify(text));
});

test("the texts of an instance are its free strings, not its colors and choices", () => {
  const { manifest } = note(
    {},
    z.strictObject({
      text: displayText(20),
      color: color(),
      side: z.enum(["left", "right"]),
      rows: z.array(z.strictObject({ label: displayText(20) })).max(3),
      extra: displayText(20).optional(),
    }),
  );
  assert.deepEqual(
    displayTexts(manifest.propsSchema, {
      text: "one",
      color: "#ffffff",
      side: "left",
      rows: [{ label: "two" }, { label: "three" }],
    }),
    ["one", "two", "three"],
  );
});

test("the exported JSON Schema of a manifest is the Zod schema", () => {
  const file = path.resolve(__dirname, "../../../docs/contracts/component-manifest-v1.schema.json");
  assert.deepEqual(
    JSON.parse(readFileSync(file, "utf8")),
    JSON.parse(JSON.stringify(componentManifestV1JsonSchema)),
  );
});
