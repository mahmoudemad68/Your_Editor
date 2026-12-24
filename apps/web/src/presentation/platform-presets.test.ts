import assert from "node:assert/strict";
import { test } from "node:test";
import { platformPresets } from "@editagent/schemas";
import { captionGuide } from "./editor/panels/caption-model";
import { PLATFORM_PRESETS, platformName, platformPreset } from "../contracts/platform-presets";

test("the web app uses the validated platform presets of the agent, and no list of its own", () => {
  assert.deepEqual(PLATFORM_PRESETS, platformPresets);
  for (const { id, names, safeZonePermille } of platformPresets) {
    assert.equal(platformName(id, "en"), names[0]);
    assert.match(platformName(id, "ar"), /\p{Script=Arabic}/u);
    const guide = captionGuide(id);
    for (const side of ["left", "right", "top", "bottom"] as const)
      assert.equal(guide[side] * 10, safeZonePermille[side]);
  }
  assert.equal(platformPreset("vhs"), undefined);
  assert.equal(platformName("vhs", "en"), "vhs");
});
