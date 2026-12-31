import assert from "node:assert/strict";
import { test } from "node:test";
import { editingToolManifests } from "./editing-tools.js";
import { ToolRegistry } from "./registry.js";
import { compileSchema, jsonValue, contentHash } from "./validation.js";
import { manifest, tool, ids, objectSchema } from "./test-support.js";
const binding = { mode: "in-process" as const, tool: tool((i) => ({ output: i, costMicros: 1 })) };
test("JSON byte budget rejects repeated large values before whole-document serialization", () => {
  const repeated = Array(20_000).fill("x".repeat(65_536));
  assert.throws(() => jsonValue(repeated), /byte limit/);
  assert.throws(() => jsonValue({ text: "\\".repeat(600_000) }), /byte limit/);
  assert.deepEqual(jsonValue({ text: "مرحبا 👩‍💻", values: [true, false, null, 1] }), {
    text: "مرحبا 👩‍💻",
    values: [true, false, null, 1],
  });
});
test("exported function names fit the portable 64-character bound without truncation", () => {
  const name = `${"a".repeat(23)}.${"b".repeat(23)}`;
  const r = new ToolRegistry();
  r.register(manifest({ name, version: "9999.9999.9999" }), binding);
  const exported = r.exportFunctions()[0] as { function: { name: string } };
  assert.equal(exported.function.name.length, 64);
  assert.match(exported.function.name, /^[A-Za-z0-9_-]+$/);
  assert.throws(() =>
    new ToolRegistry().register(
      manifest({ name: `${"a".repeat(24)}.${"b".repeat(24)}`, version: "9999.9999.9999" }),
      binding,
    ),
  );
});
test("new tool registration, exact versions, capabilities and stable faithful function export", () => {
  const r = new ToolRegistry();
  r.register(manifest(), binding);
  r.register(manifest({ version: "1.1.0" }), binding);
  r.register(
    manifest({ id: ids.command, name: "test.another", capabilities: ["vision"] }),
    binding,
  );
  assert.equal(r.discover().length, 3);
  assert.equal(r.discover("audio").length, 2);
  assert.equal(r.lookup("test.echo", "1.0.0").manifest.version, "1.0.0");
  assert.throws(() => r.lookup("test.echo", "latest"));
  const exported = JSON.stringify(r.exportFunctions());
  assert.equal(exported, JSON.stringify(r.exportFunctions()));
  assert.ok(exported.includes('"maxLength":128'));
  assert.deepEqual(
    (r.exportFunctions()[1] as { function: { parameters: unknown } }).function.parameters,
    objectSchema,
  );
  assert.throws(() => r.register(manifest(), binding), /duplicate/);
  assert.throws(() => r.register(manifest({ id: ids.command }), binding), /duplicate/);
});
test("caller manifest mutation cannot widen stored schema or permissions", () => {
  const m = structuredClone(manifest());
  const r = new ToolRegistry();
  r.register(m, binding);
  (m.inputSchema.properties as Record<string, unknown>).evil = { type: "string" };
  assert.equal(contentHash(r.lookup(m.name, m.version).manifest), contentHash(manifest()));
  assert.ok(Object.isFrozen(r.lookup(m.name, m.version).manifest));
});
for (const permission of ["shell", "filesystem", "network", "http.fetch", "asset.write"]) {
  test(`forbidden capability ${permission}`, () =>
    assert.throws(() =>
      new ToolRegistry().register(manifest({ permissions: [permission] as never }), binding),
    ));
}
test("explicit input/output field and rule errors; no coercion, defaults or Unicode corruption", () => {
  const r = new ToolRegistry();
  r.register(manifest(), binding);
  const t = r.lookup("test.echo", "1.0.0");
  for (const phase of ["input", "output"] as const) {
    assert.throws(() => r.validate(t, phase, { text: 42 }), /\/text.*type/);
    assert.throws(() => r.validate(t, phase, { text: "x", extra: 1 }), /additionalProperties/);
    assert.throws(() => r.validate(t, phase, { text: "x".repeat(129) }), /maxLength/);
    assert.throws(() => r.validate(t, phase, { text: "\ud800" }), /Unicode/);
    assert.deepEqual(r.validate(t, phase, { text: "مرحبا 👩‍💻" }), { text: "مرحبا 👩‍💻" });
  }
  assert.throws(() => jsonValue(JSON.parse('{"__proto__":{}}')));
  assert.throws(() => jsonValue({ constructor: "x" }));
  assert.throws(
    () =>
      jsonValue({
        get text() {
          throw new Error("must not run");
        },
      }),
    /Executable/,
  );
  for (const value of [NaN, Infinity, () => 1, undefined, new Date()])
    assert.throws(() => jsonValue(value));
});
test("relational validation is both enforced and exported, missing rule fields fail closed", () => {
  const r = new ToolRegistry();
  const s = {
    type: "object",
    additionalProperties: false,
    required: ["start", "end"],
    properties: { start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 0 } },
  };
  r.register(
    manifest({
      inputSchema: s,
      validationRules: [{ phase: "input", kind: "ordered", start: "start", end: "end" }],
    }),
    binding,
  );
  assert.throws(
    () => r.validate(r.lookup("test.echo", "1.0.0"), "input", { start: 2, end: 1 }),
    /ordered/,
  );
  assert.ok(JSON.stringify(r.exportFunctions()).includes('"kind":"ordered"'));
  assert.throws(() =>
    new ToolRegistry().register(
      manifest({
        inputSchema: s,
        validationRules: [{ phase: "input", kind: "ordered", start: "missing", end: "end" }],
      }),
      binding,
    ),
  );
});
for (const schema of [
  { ...objectSchema, $ref: "https://evil.invalid" },
  { type: "string", maxLength: "process.exit()" },
  { type: "array", maxItems: 1.5, items: { type: "boolean" } },
  { type: "number", maximum: Infinity },
  { type: "string", maxLength: 30, pattern: "(a+)+$" },
  { type: "object", properties: {}, additionalProperties: true },
  // Open data needs a bound, and it cannot look like an object whose fields are checked.
  { type: "object", additionalProperties: true },
  { type: "object", additionalProperties: true, maxProperties: 65 },
  { type: "object", additionalProperties: true, maxProperties: 8, required: ["a"] },
  { type: "object", additionalProperties: true, maxProperties: 8, properties: {} },
  { type: "object", additionalProperties: { type: "boolean" }, maxProperties: 8 },
  { type: "object", maxProperties: 8 },
])
  test(`hostile schema rejected ${JSON.stringify(schema)}`, () =>
    assert.throws(() => compileSchema(schema)));

test("the meta-schema checks every schema, and no schema has an effect on a later one", () => {
  const valid = { type: "string", maxLength: 3 },
    object = { type: "object", additionalProperties: false, properties: { a: valid } };
  // The subset check does not look at these values. Each round follows a refusal and a valid schema.
  for (let round = 0; round < 2; round++)
    for (const refused of [
      { ...valid, enum: "abc" },
      { ...valid, description: 5 },
      { ...object, required: "a" },
      { ...object, required: ["a", "a"] },
      { type: "array", maxItems: 2, items: valid, uniqueItems: "yes" },
    ]) {
      assert.throws(() => compileSchema(refused), {
        code: "invalid_schema",
        message: "Invalid JSON Schema",
      });
      const short = compileSchema(valid),
        long = compileSchema({ ...valid, maxLength: 9 });
      assert.notEqual(compileSchema(valid), short);
      assert.deepEqual(
        [short("four"), long("four"), short("abc"), long(4)],
        [false, true, true, false],
      );
    }
});
test("deterministic hostile JSON/property corpus preserves Unicode and rejects malformed values", () => {
  const r = new ToolRegistry();
  r.register(manifest(), binding);
  const t = r.lookup("test.echo", "1.0.0");
  let seed = 219221;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const valid = ["مرحبا", "hello world", "👩‍💻", "'\";:$()\\\\", "  text  "];
  for (let i = 0; i < 200; i++) {
    const text = valid[next() % valid.length]!;
    const original = { text };
    assert.deepEqual(r.validate(t, "input", original), original);
    assert.deepEqual(r.validate(t, "output", original), original);
    const bad = [
      { text: next() },
      { text: null },
      { text, unknown: 1 },
      { text: "\udfff" },
      { text: "a".repeat(129) },
    ][next() % 5]!;
    for (const phase of ["input", "output"] as const)
      assert.throws(() => r.validate(t, phase, bad));
  }
  const array: unknown[] = [];
  Object.defineProperty(array, "0", {
    get() {
      throw new Error("getter must never execute");
    },
    enumerable: true,
  });
  assert.throws(() => jsonValue(array), /Executable/);
});

test("manifest versions and function input contracts reject ambiguity", () => {
  for (const version of ["01.0.0", "1.02.0", "1.0.03", "1.0.0\n", "latest"])
    assert.throws(() => new ToolRegistry().register(manifest({ version }), binding));
  assert.throws(() =>
    new ToolRegistry().register(
      manifest({ inputSchema: { type: "string", maxLength: 16 } }),
      binding,
    ),
  );
  assert.throws(() => new ToolRegistry().register(manifest({ id: ids.tool + "\n" }), binding));
});

test("QA49 F1 missing/extra properties identify escaped full JSON Pointer in nested arrays", () => {
  const nested = {
    type: "object",
    additionalProperties: false,
    required: ["a/b~c"],
    properties: {
      "a/b~c": {
        type: "array",
        maxItems: 2,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["x/y~z"],
          properties: { "x/y~z": { type: "string", maxLength: 32 } },
        },
      },
    },
  };
  const r = new ToolRegistry();
  r.register(manifest({ inputSchema: nested, outputSchema: nested }), binding);
  const t = r.lookup("test.echo", "1.0.0");
  for (const phase of ["input", "output"] as const) {
    for (const [value, field, rule] of [
      [{}, "/a~1b~0c", "required"],
      [{ "a/b~c": [{}] }, "/a~1b~0c/0/x~1y~0z", "required"],
      [
        { "a/b~c": [{ "x/y~z": "ok", "extra/~": "SECRET_VALUE" }] },
        "/a~1b~0c/0/[additional-property]",
        "additionalProperties",
      ],
      [{ "a/b~c": [{ "x/y~z": 12345 }] }, "/a~1b~0c/0/x~1y~0z", "type"],
    ] as const) {
      assert.throws(
        () => r.validate(t, phase, value),
        (error: Error) => {
          assert.ok(error.message.includes(field));
          assert.ok(error.message.includes(rule));
          assert.ok(!error.message.includes("SECRET_VALUE"));
          assert.ok(!error.message.includes("12345"));
          return true;
        },
      );
    }
  }
  assert.deepEqual(
    (r.exportFunctions()[0] as { function: { parameters: unknown } }).function.parameters,
    nested,
  );
});

test("QA49 M1 caller property names never enter public validation diagnostics", () => {
  const nested = {
    type: "object",
    additionalProperties: false,
    required: ["safe/~"],
    properties: {
      "safe/~": {
        type: "array",
        maxItems: 2,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["text"],
          properties: { text: { type: "string", maxLength: 128 } },
        },
      },
    },
  };
  const r = new ToolRegistry();
  r.register(manifest({ inputSchema: nested, outputSchema: nested }), binding);
  const t = r.lookup("test.echo", "1.0.0");
  for (const key of ["SECRET_TOKEN", "secret/~path", "secret\n\t\u0001", "SECRET_".repeat(1000)]) {
    for (const phase of ["input", "output"] as const) {
      assert.throws(
        () => r.validate(t, phase, { "safe/~": [{ text: "ok", [key]: "sensitive" }] }),
        (error: Error) => {
          assert.ok(error.message.includes("/safe~1~0/0/[additional-property]"));
          assert.ok(error.message.includes("additionalProperties"));
          assert.ok(!error.message.includes("SECRET") && !error.message.includes("secret"));
          assert.ok(!error.message.includes("sensitive"));
          assert.equal(error.stack, `ToolError: ${error.message}`);
          return true;
        },
      );
    }
  }
});
test("a validation charge is a positive, bounded, remote-only declaration", () => {
  const remote = { mode: "remote", target: "media" } as const;
  const r = new ToolRegistry();
  r.register(manifest({ validationCostMicros: 1 }), remote);
  assert.equal(r.lookup("test.echo", "1.0.0").manifest.validationCostMicros, 1);
  for (const validationCostMicros of [0, -1, 1.5, 11])
    assert.throws(
      () => new ToolRegistry().register(manifest({ validationCostMicros }), remote),
      /[Mm]anifest/,
    );
  assert.throws(
    () => new ToolRegistry().register(manifest({ validationCostMicros: 1 }), binding),
    /invalid_manifest/,
  );
});
test("media edits declare a nonzero validation charge; proposals and free tools do not", () => {
  const proposals = ["editing.trim-video", "editing.split-video", "editing.remove-ranges"];
  const charges = (cost: number, proposal = false) =>
    editingToolManifests(cost)
      .filter((m) => proposals.includes(m.name) === proposal)
      .map((m) => m.validationCostMicros);
  assert.deepEqual(charges(1000, true), [undefined, undefined, undefined]);
  assert.ok(charges(1000).length > 0);
  // ceil(F/10): a positive cost never rounds to a free rejection and never exceeds itself.
  for (const [cost, charge] of [
    [1, 1],
    [9, 1],
    [10, 1],
    [11, 2],
    [1000, 100],
    [1000000, 100000],
  ] as const)
    assert.deepEqual([cost, new Set(charges(cost))], [cost, new Set([charge])]);
  assert.ok([...charges(0), ...charges(0, true)].every((c) => c === undefined));
});
test("the fingerprint binds the validation charge, so another default is another binding", () => {
  const remote = { mode: "remote", target: "media" } as const;
  const fingerprint = (change: Parameters<typeof manifest>[0]) => {
    const r = new ToolRegistry();
    r.register(manifest(change), remote);
    return r.lookup("test.echo", "1.0.0").fingerprint;
  };
  const fingerprints = [{}, { validationCostMicros: 1 }, { validationCostMicros: 2 }].map(
    fingerprint,
  );
  assert.equal(new Set(fingerprints).size, 3);
  assert.equal(fingerprint({ validationCostMicros: 1 }), fingerprints[1]);
});
