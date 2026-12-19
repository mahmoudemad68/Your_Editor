import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { DemoEntry } from "./demo-entry";

afterEach(cleanup);

const PROVENANCE = {
  kind: "synthetic-fixture",
  simulated: true,
  fixtureId: "x",
  fixtureVersion: "1",
  author: "test",
  license: "test",
  note: "Test data.",
} as const;

function summary(
  scenarioId: string,
  title: string,
  nativeTitle: DemoScenarioSummary["nativeTitle"],
): DemoScenarioSummary {
  return {
    scenarioId,
    title,
    nativeTitle,
    description: "Sample.",
    languages: ["en"],
    projectId: `demo_project_${scenarioId}`,
    timelineId: `demo_timeline_${scenarioId}`,
    provenance: { ...PROVENANCE, fixtureId: scenarioId },
  };
}

const SCENARIOS = [
  summary("podcast", "Podcast clip (English)", null),
  summary("lesson", "Arabic lesson", { text: "درس قصير", lang: "ar", dir: "rtl" }),
];

test("the Arabic scenario name is isolated with its own lang and dir inside an LTR title", () => {
  render(<DemoEntry scenarios={SCENARIOS} />);
  const heading = screen.getByRole("heading", { level: 3, name: "درس قصير (Arabic lesson)" });
  // The heading follows the English page direction; it does not resolve from its first character.
  assert.equal(heading.getAttribute("dir"), null);
  const native = heading.querySelector("bdi");
  assert.ok(native, "native-script name is wrapped in <bdi>");
  assert.equal(native.getAttribute("lang"), "ar");
  assert.equal(native.getAttribute("dir"), "rtl");
  assert.equal(native.textContent, "درس قصير");
  // Authored order: native name first, then the English title.
  assert.equal(heading.firstChild, native);
  // happy-dom treats the sr-only span as a block, so its computed name gains a space before ":".
  assert.ok(screen.getByRole("link", { name: /^Open demo ?: درس قصير \(Arabic lesson\)$/ }));
});

test("scenarios without a native-script name render the plain English title", () => {
  render(<DemoEntry scenarios={SCENARIOS} />);
  const heading = screen.getByRole("heading", { level: 3, name: "Podcast clip (English)" });
  assert.equal(heading.querySelector("bdi"), null);
  assert.equal(heading.textContent, "Podcast clip (English)");
});
