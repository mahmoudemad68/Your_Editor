import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComponentError, builtinComponents } from "./index.js";
import { builtinComponentFactory, type ComponentFrame } from "./react.js";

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
