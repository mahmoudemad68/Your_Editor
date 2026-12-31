import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComponentError, builtinComponents, type ComponentDefinition } from "./index.js";
import solid from "./plugins/solid-v1/manifest.js";
import {
  ComponentFactory,
  builtinComponentFactory,
  componentPlugin,
  type ComponentFrame,
} from "./react.js";

const frame = (n: number): ComponentFrame => ({
  frame: n,
  durationInFrames: 90,
  frameRate: { numerator: 30, denominator: 1 },
  width: 640,
  height: 360,
  Text: ({ text }) => createElement("b", null, text),
  textStyle: { fontFamily: "Planned" },
});

test("the factory creates every registered component by name and version", () => {
  for (const { name, version, preview } of builtinComponents.list()) {
    const draw = (n: number) =>
      renderToStaticMarkup(
        builtinComponentFactory.create({ name, version, props: preview.props }, frame(n)),
      );
    assert.ok(draw(0).length > 0, name);
    // The same frame and props give the same picture.
    assert.equal(draw(30), draw(30), name);
  }
});

test("a sentence that arrives word by word is still one text", () => {
  // Separate boxes would lose the spaces and the order of a line with two directions.
  const text = "  ثلاث  عادات with EditAgent, 3 times ",
    props = { text, textColor: "#ffffff", accentColor: "#ffd166", placement: "middle" },
    html = renderToStaticMarkup(
      builtinComponentFactory.create({ name: "animated-text", version: "1.0.0", props }, frame(9)),
    );
  assert.equal(html.replace(/<[^>]+>/g, ""), text);
  assert.doesNotMatch(html, /inline-block/);
});

test("props reach the markup as text and never as markup", () => {
  const html = renderToStaticMarkup(
    builtinComponentFactory.create(
      {
        name: "title",
        version: "1.0.0",
        props: {
          text: "<script>1</script>",
          color: "#ffffff",
          background: "#16324f",
          fontSize: 40,
        },
      },
      frame(0),
    ),
  );
  assert.ok(html.includes("<b>&lt;script&gt;1&lt;/script&gt;</b>"));
  assert.ok(html.includes("font-family:Planned"));
  assert.ok(html.includes("background-color:#16324f"));
});

test("an unknown component is an error, not an empty picture", () => {
  for (const [name, version] of [
    ["title", "1.0.1"],
    ["constructor", "1.0.0"],
  ] as const)
    assert.throws(
      () => builtinComponentFactory.create({ name, version, props: {} }, frame(0)),
      (error: unknown) => error instanceof ComponentError && error.code === "unknown_component",
    );
});

test("the factory refuses what the registry refuses, before it can draw", () => {
  const plugin = (change: Partial<ComponentDefinition["manifest"]> = {}) =>
      componentPlugin({ ...solid, manifest: { ...solid.manifest, ...change } }, () =>
        createElement("b", null, "drawn"),
      ),
    code = (expected: string) => (error: unknown) =>
      error instanceof ComponentError && error.code === expected;
  for (const source of ["external", "generated"] as const)
    assert.throws(
      () =>
        new ComponentFactory([plugin(), plugin({ source, trustLevel: "untrusted", name: "far" })]),
      code("untrusted_component"),
      source,
    );
  assert.throws(
    () => new ComponentFactory([plugin({ trustLevel: "untrusted" })]),
    code("untrusted_component"),
  );
  // The manifest rules refuse the claim that foreign code is trusted.
  assert.throws(() => new ComponentFactory([plugin({ source: "external" })]), /trustLevel/);
  assert.throws(() => new ComponentFactory([plugin(), plugin()]), code("duplicate_component"));
  assert.doesNotThrow(() => new ComponentFactory([plugin()]));
});
