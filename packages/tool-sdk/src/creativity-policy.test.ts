import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPONENT_CATEGORIES } from "@editagent/domain";
import {
  CREATIVITY_POLICY,
  TOOL_CATEGORIES,
  isCreativityLevel,
  levelAllowsAssetSource,
  levelAllowsComponent,
  levelAllowsTool,
  requireInputForLevel,
  requireToolForLevel,
  type CreativityLevel,
} from "./creativity-policy.js";
import { REVIEWED_TOOLS } from "./tool-surface.js";
import { safeErrorCode } from "./validation.js";

const { conservative, balanced, creative } = CREATIVITY_POLICY;

test("every reviewed tool has a category, and no category is left over", () => {
  const reviewed = new Set([...REVIEWED_TOOLS.keys()].map((key) => key.split("@")[0]!));
  assert.deepEqual([...TOOL_CATEGORIES.keys()].sort(), [...reviewed].sort());
});

test("AC1: a Conservative run has cleanup, cut, caption and audio tools only", () => {
  // `memory` and `search` edit nothing. Their arguments have levels of their own.
  assert.deepEqual([...conservative.tools].sort(), [
    "audio",
    "caption",
    "cleanup",
    "cut",
    "memory",
    "search",
  ]);
  // Written out, so that a change of a category shows up here as a change of what a creator allows.
  assert.deepEqual(
    [...TOOL_CATEGORIES.keys()].filter((name) => !levelAllowsTool("conservative", name)).sort(),
    [
      "components.list-components",
      "editing.add-component",
      "editing.add-transition",
      "editing.add-zoom",
      "editing.change-speed",
      "editing.crop-video",
      "editing.insert-broll",
      "editing.reframe-video",
      "editing.resize-video",
      "editing.set-font-role",
    ],
  );
});

test("a Conservative run cannot add motion graphics or B-roll", () => {
  assert.deepEqual(conservative.components, []);
  for (const category of creative.components)
    assert.equal(levelAllowsComponent("conservative", category), false, category);
  for (const source of ["library_image", "library_b_roll", "library_sound_effect"] as const)
    assert.equal(levelAllowsAssetSource("conservative", source), false, source);
  assert.equal(levelAllowsAssetSource("conservative", "library_music"), true);
  assert.equal(levelAllowsComponent("balanced", "lower_third"), true);
  assert.equal(levelAllowsAssetSource("balanced", "library_b_roll"), true);
});

test("each level contains the one before it", () => {
  for (const [less, more] of [
    [conservative, balanced],
    [balanced, creative],
  ] as const)
    for (const part of ["tools", "components", "assetSources"] as const) {
      const wider: readonly string[] = more[part];
      assert.ok(
        less[part].every((v) => wider.includes(v)),
        part,
      );
      assert.ok(wider.length > less[part].length, part);
    }
});

test("unknown levels and tools are refused, and the table cannot be changed", () => {
  for (const level of ["autonomous", "constructor", "__proto__", "", null, undefined, 1]) {
    assert.equal(isCreativityLevel(level), false);
    assert.equal(levelAllowsTool(level as CreativityLevel, "editing.trim-video"), false);
    assert.equal(levelAllowsComponent(level as CreativityLevel, "text"), false);
    assert.equal(levelAllowsAssetSource(level as CreativityLevel, "project_upload"), false);
  }
  assert.throws(() => requireToolForLevel("creative", "editing.unknown"), { code: "denied" });
  assert.throws(() => requireToolForLevel("conservative", "editing.add-zoom"), {
    code: "creativity_denied",
  });
  assert.equal(safeErrorCode("creativity_denied"), "creativity_denied");
  assert.throws(() => (conservative.tools as string[]).push("speed"), TypeError);
});

test("US-409: a run cannot remember a style that its own level does not allow", () => {
  const decided = {
    captionStyle: {},
    musicGainDb: -12,
    editingStyle: "energetic",
    pacing: "fast",
    colors: { primary: "#112233" },
    fonts: [{ role: "titles", fontId: "cairo" }],
    aspectRatio: "9:16",
    zoomIntensity: 1.2,
    transitionStyle: "dissolve",
  };
  const refused = (level: string) =>
    Object.entries(decided)
      .filter(([field, value]) => {
        try {
          requireInputForLevel(level as CreativityLevel, "memory.record-style", {
            basis: "user_request",
            fonts: [],
            [field]: value,
          });
          return false;
        } catch (error) {
          assert.equal((error as { code: string }).code, "creativity_denied");
          return true;
        }
      })
      .map(([field]) => field);
  assert.deepEqual(refused("conservative"), [
    "fonts",
    "aspectRatio",
    "zoomIntensity",
    "transitionStyle",
  ]);
  assert.deepEqual(refused("balanced"), ["transitionStyle"]);
  assert.deepEqual(refused("creative"), []);
  assert.equal(refused("autonomous").length, 6);
  requireInputForLevel("conservative", "memory.record-style", {
    fonts: [],
    transitionStyle: "cut",
  });
  // The arguments of every other tool are a question of its category alone.
  requireInputForLevel("conservative", "editing.add-zoom", { zoomIntensity: 3 });
});

test("US-413: only a Creative run may cover a third of the video", () => {
  const denied = (level: string, density: unknown) => {
    try {
      requireInputForLevel(level as CreativityLevel, "editing.insert-broll", { density });
      return false;
    } catch (error) {
      assert.equal((error as { code: string }).code, "creativity_denied");
      return true;
    }
  };
  assert.deepEqual(
    ["conservative", "balanced", "creative", "autonomous"].map((level) => [
      denied(level, "light"),
      denied(level, "full"),
    ]),
    [
      [true, true],
      [false, true],
      [false, false],
      [true, true],
    ],
  );
  assert.equal(denied("balanced", undefined), true);
});

test("US-401: a run lists and adds only the component categories of its level", () => {
  const allowed = (level: string, tool: string) =>
    COMPONENT_CATEGORIES.filter((category) => {
      try {
        requireInputForLevel(level as CreativityLevel, tool, { category, categories: [category] });
        return true;
      } catch (error) {
        assert.equal((error as { code: string }).code, "creativity_denied");
        return false;
      }
    });
  for (const tool of ["components.list-components", "editing.add-component"]) {
    assert.deepEqual(allowed("conservative", tool), []);
    assert.deepEqual(allowed("balanced", tool), ["text", "lower_third", "callout", "progress"]);
    assert.deepEqual(allowed("creative", tool), [...COMPONENT_CATEGORIES]);
    assert.deepEqual(allowed("autonomous", tool), []);
  }
  // One category outside the level refuses the whole list.
  assert.throws(
    () =>
      requireInputForLevel("balanced", "components.list-components", {
        categories: ["text", "title"],
      }),
    { code: "creativity_denied" },
  );
});

test("US-403: only a Creative run has transitions, like the component category", () => {
  for (const [level, allowed] of [
    ["conservative", false],
    ["balanced", false],
    ["creative", true],
    ["autonomous", false],
  ] as const) {
    assert.equal(levelAllowsTool(level as CreativityLevel, "editing.add-transition"), allowed);
    assert.equal(levelAllowsComponent(level as CreativityLevel, "transition"), allowed);
  }
});

test("US-412: a run searches only the asset sources of its level", () => {
  const allowed = (level: string) =>
    ["music", "sound_effect", "broll", "icon"].filter((category) => {
      try {
        requireInputForLevel(level as CreativityLevel, "assets.search-assets", { category });
        return true;
      } catch (error) {
        assert.equal((error as { code: string }).code, "creativity_denied");
        return false;
      }
    });
  assert.deepEqual(allowed("conservative"), ["music"]);
  assert.deepEqual(allowed("balanced"), ["music", "broll", "icon"]);
  assert.deepEqual(allowed("creative"), ["music", "sound_effect", "broll", "icon"]);
  assert.deepEqual(allowed("autonomous"), []);
  assert.throws(
    () => requireInputForLevel("creative", "assets.search-assets", { category: "font" }),
    { code: "creativity_denied" },
  );
});
