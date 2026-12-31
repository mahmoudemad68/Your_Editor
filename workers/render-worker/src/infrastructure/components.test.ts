import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ComponentError,
  ComponentRegistry,
  builtinComponents,
  defineComponent,
  displayText,
} from "@editagent/components";
import type { ComponentProp } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont } from "@editagent/font-core";
import { mapTimeline, TimelineMappingError } from "@editagent/composition";
import type { TimelineInput } from "../application/ports.js";
import { PermanentJobError } from "@editagent/job-queue";
import { z } from "zod";
import { RenderSchemaError, parseRenderInput } from "./contract.js";
import { planTextFaces } from "./text-faces.js";
import { timelineFixture } from "./timeline-mapping.test.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const TITLE = { text: "Hello", color: "#ffffff", background: "#000000", fontSize: 24 };

/** The fixture with one instance on a graphics track, as `AddComponent` saves it. */
function withComponent(name: string, version: string, props: Record<string, ComponentProp>) {
  const input = timelineFixture(),
    { timeline } = input.props,
    clip = timeline.tracks[0]!.clips[0]!;
  timeline.tracks.push({
    id: id(510),
    timelineId: timeline.id,
    kind: "graphics",
    clips: [
      {
        ...clip,
        id: id(511),
        trackId: id(510),
        kind: "graphics",
        sourceId: null,
        componentId: id(520),
        inPoint: "0",
        outPoint: "1000000",
        timelineStartUs: "0",
        effects: [],
      },
    ],
    transitions: [],
  });
  timeline.componentsV1 = [{ id: id(520), name, version, props }];
  return input;
}
/** The registry's own error behind the sanitized one of the job. */
function refusal(input: TimelineInput): ComponentError {
  try {
    parseRenderInput(input);
  } catch (error) {
    assert.ok(error instanceof PermanentJobError);
    const mapping = error.cause;
    assert.ok(mapping instanceof TimelineMappingError);
    assert.equal(mapping.stage, "component_resolution");
    assert.ok(mapping.cause instanceof ComponentError);
    return mapping.cause;
  }
  return assert.fail("The render input was accepted.");
}

test("the render contract accepts an instance of a registered component", () => {
  const input = withComponent("title", "1.0.0", TITLE);
  assert.deepEqual(parseRenderInput(input), input);
  const [component] = mapTimeline(input).components!;
  assert.deepEqual([component!.name, component!.texts, component!.fonts], ["title", ["Hello"], []]);
});

test("invalid props are refused before a render, and the error names the field", () => {
  const cases: [Record<string, ComponentProp>, string][] = [
    [{ ...TITLE, fontSize: 500 }, "/fontSize"],
    [{ ...TITLE, color: "url(https://example.com/x)" }, "/color"],
    [{ ...TITLE, text: "hid‮den" }, "/text"],
    [{ text: "Hello", color: "#ffffff", background: "#000000" }, "/fontSize"],
    [{ ...TITLE, extra: true }, "/[unknown-property]"],
  ];
  for (const [props, field] of cases) {
    const error = refusal(withComponent("title", "1.0.0", props));
    assert.equal(error.code, "invalid_component_props");
    // One prop can break more than one rule.
    assert.ok(error.problems.length > 0);
    assert.ok(error.problems.every((problem) => problem.field === field));
    assert.ok(error.message.includes(field));
    // The value is caller data and stays out of messages.
    assert.ok(!error.message.includes("example.com"));
  }
});

/** The fields that the JSON schema refused, behind the sanitized error of the job. */
function schemaRefusal(input: unknown) {
  try {
    parseRenderInput(input);
  } catch (error) {
    assert.ok(error instanceof PermanentJobError);
    assert.equal(error.message, "Invalid render contract.");
    // A log or a copy of the job error does not show the cause.
    assert.ok(!Object.keys(error).includes("cause"));
    assert.ok(error.cause instanceof RenderSchemaError);
    assert.ok(!/secret/i.test(JSON.stringify(error.cause) + error.cause.message));
    return error.cause.problems.map(({ field, rule }) => `${field} ${rule}`);
  }
  return assert.fail("The render input was accepted.");
}

test("props that the JSON schema refuses are named too, without the words of the caller", () => {
  const at = "/props/timeline/componentsV1/0/props";
  for (const [change, ...problems] of [
    [{ fontSize: null }, `${at}/fontSize type`],
    [{ text: "" }, `${at}/text minLength`],
    [{ text: "secret".repeat(200) }, `${at}/text maxLength`],
    [{ text: " \n" }, `${at}/text pattern`],
    [{ text: { secret: null } }, `${at}/text/[unknown-property] type`],
    [{ secretName: null }, `${at}/[unknown-property] type`],
    [
      { "secret name": 1 },
      `${at}/[unknown-property] pattern`,
      `${at}/[unknown-property] propertyNames`,
    ],
  ] as [object, ...string[]][])
    assert.deepEqual(
      schemaRefusal(withComponent("title", "1.0.0", { ...TITLE, ...change })),
      problems,
    );
  // No manifest says which names an unknown component has.
  assert.deepEqual(schemaRefusal(withComponent("secret", "1.0.0", { text: "" })), [
    `${at}/[unknown-property] minLength`,
  ]);
  // Up to the limit of the schema the registry names the field.
  for (const text of ["x".repeat(201), "x".repeat(1000)])
    assert.deepEqual(
      refusal(withComponent("title", "1.0.0", { ...TITLE, text })).problems.map((p) => p.field),
      ["/text"],
    );
});

test("US-403: a transition has to be a registered one, with valid props, between two clips", () => {
  const joined = (component: object, change: object = {}) => {
      const input = timelineFixture();
      Object.assign(input.props.timeline.tracks[0]!.transitions[0]!, {
        ...{ kind: "component", durationUs: "400000", sound: "crossfade", component },
        ...change,
      });
      return input;
    },
    slide = (props: object) => ({ name: "slide", version: "1.0.0", props }),
    at = "/props/timeline/tracks/0/transitions/0";
  const valid = joined(slide({ direction: "left" }));
  assert.deepEqual(parseRenderInput(valid), valid);
  assert.deepEqual(
    refusal(joined(slide({ direction: "around" }))).problems.map((p) => p.field),
    ["/direction"],
  );
  assert.equal(refusal(joined({ ...slide({}), version: "9.0.0" })).code, "unknown_component");
  // What the JSON schema refuses is named by its place, without the words of the caller.
  assert.deepEqual(schemaRefusal(joined(slide({ direction: null }))), [
    `${at}/component/props/direction type`,
  ]);
  assert.deepEqual(schemaRefusal(joined(slide({ secretName: null }))), [
    `${at}/component/props/[unknown-property] type`,
  ]);
  assert.ok(
    schemaRefusal(joined(slide({ direction: "left" }), { sound: "secret" })).includes(
      `${at}/sound enum`,
    ),
  );
  // A title draws no clips, and a transition has none on a graphics track.
  const stage = (input: TimelineInput) => {
    try {
      mapTimeline(input);
    } catch (error) {
      assert.ok(error instanceof TimelineMappingError);
      return error.stage;
    }
    return null;
  };
  const title = { name: "title", version: "1.0.0", props: TITLE };
  assert.equal(stage(joined(title)), "component_resolution");
  assert.equal(
    stage(withComponent("slide", "1.0.0", { direction: "left" })),
    "component_resolution",
  );
});

test("the rest of a render input is named the same way", () => {
  const input = () => withComponent("title", "1.0.0", TITLE);
  const changed = (change: (value: ReturnType<typeof input>) => void) => {
    const value = input();
    change(value);
    return value;
  };
  for (const [value, ...problems] of [
    [
      changed((v) => Object.assign(v.props.timeline.tracks[0]!.clips[0]!, { opacity: "secret" })),
      "/props/timeline/tracks/0/clips/0/opacity type",
    ],
    [{ ...input(), secret: 1 }, "/[unknown-property] additionalProperties"],
    [
      changed((v) => {
        v.props.components = [
          { componentId: id(9), type: "title-v1", props: { ...TITLE, fontSize: 500 } },
        ];
      }),
      "/props/components/0/props/fontSize maximum",
    ],
    [
      {
        ...input(),
        compositionId: "FixtureV1",
        props: { title: "", background: "#000000" },
        ...{ width: 640, height: 360, frameRate: { numerator: 30, denominator: 1 } },
        durationInFrames: 30,
      },
      "/props/title minLength",
    ],
    [null, "/ type"],
    [{ compositionId: "secret" }, "/schemaVersion required"],
  ] as [unknown, ...string[]][])
    assert.deepEqual(schemaRefusal(value), problems);
});

test("a timeline with B-roll and a component names the refused field of either", () => {
  const input = (props: object = {}, broll: object = {}) => {
    const value = withComponent("title", "1.0.0", { ...TITLE, ...props }),
      { timeline } = value.props,
      clip = timeline.tracks[0]!.clips[0]!;
    timeline.composition.durationUs = "6000000";
    timeline.sources.push({ id: id(530), kind: "video", durationUs: "2000000" });
    timeline.tracks.splice(1, 0, {
      id: id(531),
      timelineId: timeline.id,
      kind: "overlay",
      clips: [
        {
          ...clip,
          ...{ id: id(532), trackId: id(531), kind: "overlay", sourceId: id(530) },
          ...{ inPoint: "0", outPoint: "2000000", timelineStartUs: "3000000" },
        },
      ],
      transitions: [],
    });
    timeline.brollV1 = {
      ...{ schemaVersion: "1.0.0", trackId: id(531), hookEndUs: "3000000" },
      ...broll,
    };
    return value;
  };
  assert.deepEqual(parseRenderInput(input()), input());
  const plan = mapTimeline(input());
  assert.deepEqual(
    plan.clips.map(({ clip }) => clip.kind),
    ["video", "video", "overlay", "graphics"],
  );
  assert.deepEqual(
    plan.components!.map(({ name }) => name),
    ["title"],
  );
  assert.deepEqual(schemaRefusal(input({ fontSize: null })), [
    "/props/timeline/componentsV1/0/props/fontSize type",
  ]);
  assert.deepEqual(
    refusal(input({ fontSize: 500 })).problems.map(({ field }) => field),
    ["/fontSize"],
  );
  assert.deepEqual(schemaRefusal(input({}, { hookEndUs: "2999999" })), [
    "/props/timeline/brollV1/hookEndUs pattern",
  ]);
});

/** The fixture with a `title-v1` binding, as a job from before US-401 has it. */
function withBoundTitle(text: string) {
  const input = withComponent("title", "1.0.0", TITLE);
  delete input.props.timeline.componentsV1;
  input.props.components = [{ componentId: id(520), type: "title-v1", props: { ...TITLE, text } }];
  return input;
}
test("a title of an older job keeps its characters, and a Windows line break is one line break", () => {
  for (const [text, drawn] of [
    ["سطر أول\r\nسطر ثان", "سطر أول\nسطر ثان"],
    // Chrome gives a CR alone no width, but it keeps the letters apart, so it stays.
    ["بب\rبب", "بب\rبب"],
    ["\u2068EditAgent\u2069 مرحبا", "\u2068EditAgent\u2069 مرحبا"],
  ] as const) {
    const input = withBoundTitle(text);
    // The job itself stays as it is, because its hash is its identity.
    assert.deepEqual(parseRenderInput(input), input);
    const [title] = mapTimeline(input).components!;
    assert.deepEqual([title!.props.text, title!.texts], [drawn, [drawn]]);
    // A new title follows the rules for authors.
    const error = refusal(withComponent("title", "1.0.0", { ...TITLE, text }));
    assert.deepEqual(
      error.problems.map(({ field }) => field),
      ["/text"],
    );
  }
  assert.throws(() => parseRenderInput(withBoundTitle("half \ud800")), PermanentJobError);
});

test("a component outside the registry never reaches the browser", () => {
  for (const [name, version] of [
    ["title", "1.0.1"],
    ["title", "2.0.0"],
    ["unknown", "1.0.0"],
    ["constructor", "1.0.0"],
  ] as const)
    assert.equal(refusal(withComponent(name, version, TITLE)).code, "unknown_component");
  assert.throws(() => parseRenderInput(withComponent("../title", "1.0.0", TITLE)));
});

test("the fonts of a manifest draw its text, unless the project chose a title font", async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), "component-fonts-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const bundled = (name: string) => BUNDLED_FONTS.find((font) => font.id === name)!,
    installed = path.join(work, "installed.ttf");
  await writeFile(installed, await readBundledFont(bundled("cairo")));
  const registry = new ComponentRegistry([
    defineComponent({
      ...builtinComponents.find({ name: "title", version: "1.0.0" })!,
      name: "serif-note",
      props: z.strictObject({ text: displayText(100) }),
      requiredFonts: ["montserrat"],
      preview: { props: { text: "Note" }, atUs: "0" },
    }),
  ]);
  const input = withComponent("serif-note", "1.0.0", { text: "Hello" });
  const plan = async () => planTextFaces(input, mapTimeline(input, registry), [], work, installed);
  const own = await plan();
  assert.deepEqual([own.captions, own.titles], [[], []]);
  assert.deepEqual(
    own.components!["serif-note@1.0.0"]!.map((face) => face.name),
    [`${bundled("montserrat").sha256}.ttf`],
  );
  input.props.timeline.fontRolesV1 = { titles: "inter" };
  const chosen = await plan();
  assert.equal(chosen.components, undefined);
  assert.deepEqual(
    chosen.titles.map((face) => face.name),
    [`${bundled("inter").sha256}.ttf`],
  );
});
