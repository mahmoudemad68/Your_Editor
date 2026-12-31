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

/** A transition over ten frames of 640×360. */
const transition = (name: string, props: object, n: number) =>
  renderToStaticMarkup(
    builtinComponentFactory.create(
      { name, version: "1.0.0", props },
      {
        ...frame(n),
        durationInFrames: 10,
        from: createElement("i", null, "old"),
        to: createElement("i", null, "new"),
      },
    ),
  );
const numbers = (html: string, pattern: RegExp) =>
  [...html.matchAll(pattern)].map((match) => Number(match[1]));
const opacities = (html: string) => numbers(html, /opacity:([\d.]+)/g);

test("US-403: every transition starts at the old clip, ends at the new one, and mirrors itself", () => {
  const transitions = builtinComponents.list("transition");
  assert.equal(transitions.length, 4);
  for (const { name, preview, duration, aspectRatios } of transitions) {
    assert.deepEqual(duration, transitions[0]!.duration, name);
    assert.equal(aspectRatios.length, 3, name);
    const pictures = Array.from({ length: 10 }, (_, n) => transition(name, preview.props, n));
    assert.equal(new Set(pictures).size, 10, name);
    assert.ok(pictures[0]!.includes("old") && pictures[9]!.includes("new"), name);
  }
});

test("a crossfade gives both clips shares that add up to one", () => {
  for (let n = 0; n < 10; n++) {
    const [old, next] = opacities(transition("crossfade", {}, n)) as [number, number];
    assert.ok(Math.abs(next - (n + 0.5) / 10) < 1e-9);
    assert.ok(Math.abs(old + next - 1) < 1e-9);
  }
});

test("a dip shows the color alone around the cut, and only one clip at a time", () => {
  for (const color of ["black", "white"]) {
    const pictures = Array.from({ length: 10 }, (_, n) => transition("dip", { color }, n));
    assert.deepEqual(
      pictures.map((html) => html.includes("old")),
      pictures.map((_, n) => n < 5),
    );
    assert.ok(pictures.every((html) => html.includes("old") !== html.includes("new")));
    assert.ok(pictures.every((html) => html.includes(`background-color:${color}`)));
    assert.deepEqual(
      pictures.map((html) => opacities(html)[0] === 1),
      pictures.map((_, n) => n === 4 || n === 5),
    );
  }
});

test("a slide moves both clips by the same way and leaves no gap", () => {
  for (const [direction, axis, size, sign] of [
    ["left", "X", 640, -1],
    ["right", "X", 640, 1],
    ["up", "Y", 360, -1],
    ["down", "Y", 360, 1],
  ] as const) {
    let last = 0;
    for (let n = 0; n < 10; n++) {
      const [old, next] = numbers(
        transition("slide", { direction }, n),
        new RegExp(`translate${axis}\\((-?\\d+)px\\)`, "g"),
      ).map((pixels) => pixels * sign) as [number, number];
      // The old clip lies one pixel under the new one.
      assert.equal(next + size - old, 1, direction);
      assert.ok(old > last && old < size, direction);
      last = old;
    }
  }
});

test("a zoom never shows what is behind the clips before the new one covers the frame", () => {
  for (let n = 0; n < 10; n++) {
    const html = transition("zoom-through", {}, n),
      [old, next] = numbers(html, /scale\(([\d.]+)\)/g) as [number, number],
      [behind, above] = opacities(html) as [number, number];
    assert.ok(old > 1 && old < 2 && next > 0.5 && next < 1);
    assert.ok(behind === 1 || above === 1, String(n));
  }
});
