import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TimelineCompositionProps } from "@editagent/composition";
import { TimelineComposition } from "@editagent/composition/react";

const props: Omit<TimelineCompositionProps, "audioMix"> = {
  width: 320,
  height: 180,
  fps: 25,
  durationInFrames: 25,
  plan: {
    clips: [],
    timing: {
      width: 320,
      height: 180,
      frameRate: { numerator: 25, denominator: 1 },
      durationInFrames: 25,
    },
  },
  assets: [],
  components: [],
  background: "#123456",
  captionStyle: { color: "#ffffff", background: "#000000", fontSize: 24, direction: "auto" },
};
/** Input props reach the bundle as JSON, so the type does not protect it from a missing value. */
const markup = (change: { audioMix?: string | null | undefined }) =>
  renderToStaticMarkup(
    createElement(TimelineComposition, { ...props, ...change } as TimelineCompositionProps),
  );

test("a missing sound track draws the same picture as null", () => {
  const silent = markup({ audioMix: null });
  assert.match(silent, /#123456/);
  assert.equal(markup({}), silent);
  assert.equal(markup({ audioMix: undefined }), silent);
});

test("a given sound track is still mounted", () => {
  // Remotion's Audio needs the config of a registered composition, which shows that it was reached.
  assert.throws(() => markup({ audioMix: "mix.wav" }), /No video config found/);
});
