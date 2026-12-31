/**
 * US-402: every component draws the same picture for the same frame, and fits each ratio of its
 * manifest. The pictures are lossless stills of the render bundle in Chrome. A component that is
 * added later is tested without a change here.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { probePicture, readFrame } from "../../tools/render/visual-diff.mjs";
import {
  ARABIC,
  SIZES,
  builtinComponents,
  componentJob,
  openStills,
} from "./support/component-stills.mjs";

const BACKGROUND = "#5c677d",
  components = builtinComponents.list();
/** The motion graphics, which leave the edges of the frame to the video. */
const pack = components.filter(({ name }) => name in ARABIC && name !== "title");
let work;
before(async () => (work = await mkdtemp(path.join(tmpdir(), "motion-graphics-"))));
after(() => rm(work, { recursive: true, force: true }));

const sample = ({ name, version, preview }, arabic = false) => ({
  name,
  version,
  props: { ...preview.props, ...(arabic ? ARABIC[name] : {}) },
});
/** The two shapes of the callout are two pictures. */
const withBox = (instances) =>
  instances.flatMap((item) =>
    item.name === "callout" ? [item, { ...item, props: { ...item.props, shape: "box" } }] : [item],
  );
/** Every frame of a job as a file, from a browser of its own. */
async function pictures(raw, tabs) {
  const stills = await openStills(raw);
  try {
    return await stills.drawAll(await mkdtemp(path.join(work, "frames-")), tabs);
  } finally {
    await stills.close();
  }
}
/** Shows each instance for three frames. The one in the middle has no animation. */
async function atRest(instances, size, options) {
  const files = await pictures(
    componentJob(instances, size, { background: BACKGROUND, clipFrames: 3, ...options }),
  );
  assert.equal(files.length, instances.length * 3);
  return instances.map((_, n) => files[n * 3 + 1]);
}
/** Where a picture differs from the background: the number of pixels and their bounds. */
function drawn(file) {
  const { width, height, bytes } = readFrame(file, probePicture(file)),
    background = [1, 3, 5].map((at) => parseInt(BACKGROUND.slice(at, at + 2), 16)),
    box = { width, height, count: 0, left: width, top: height, right: -1, bottom: -1 };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (background.some((value, c) => Math.abs(bytes[(y * width + x) * 3 + c] - value) > 12)) {
        box.count++;
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y);
      }
  return box;
}

const CLIP = 12;
for (const ratio of ["9:16", "16:9"])
  test(`AC1: a second render is the same picture, pixel by pixel (${ratio})`, async () => {
    const instances = withBox([
        ...components.map((component) => sample(component)),
        ...pack.map((component) => sample(component, true)),
      ]),
      raw = componentJob(instances, SIZES[ratio], { background: BACKGROUND, clipFrames: CLIP }),
      // In the second render each tab draws other frames, in another order.
      first = await pictures(raw, 1),
      second = await pictures(raw, 3);
    assert.equal(first.length, instances.length * CLIP);
    assert.equal(second.length, first.length);
    const bytes = await Promise.all(first.map((file) => readFile(file)));
    for (const [frame, file] of second.entries())
      assert.ok(
        bytes[frame].equals(await readFile(file)),
        `${instances[Math.floor(frame / CLIP)].name} at frame ${frame}`,
      );
    for (const [n, { name }] of instances.entries()) {
      assert.ok(drawn(first[n * CLIP + 6]).count > 100, `${name} is empty`);
      // The motion graphics move, so equal renders are not just one picture.
      if (pack.some((component) => component.name === name))
        assert.ok(!bytes[n * CLIP].equals(bytes[n * CLIP + 6]), `${name} does not move`);
    }
  });

/** The longest text that a prop admits. */
const fill = (words, length) => words.repeat(length).slice(0, length).trim();
const LONGEST = {
  "wide letters without a space": (length) => "W".repeat(length),
  "long words": (length) => fill("Professionally responsible ", length),
  "Arabic with marks": (length) => fill("مُسْتَشْفَيَاتُهُمْ وَاسْتِرَاتِيجِيَّاتُنَا ", length),
  "short lines": (length) => fill("a\n", length),
};
for (const [ratio, size] of Object.entries(SIZES))
  test(`AC2: the longest texts stay inside a ${ratio} frame`, async () => {
    const instances = [];
    for (const component of pack.filter(({ aspectRatios }) => aspectRatios.includes(ratio)))
      for (const [kind, text] of Object.entries(LONGEST)) {
        const texts = Object.entries(component.propsSchema.properties).filter(
          ([, { type, pattern, enum: choices }]) => type === "string" && !pattern && !choices,
        );
        assert.ok(texts.length > 0, component.name);
        const item = sample(component);
        for (const [name, { maxLength }] of texts) item.props[name] = text(maxLength);
        if ("backdropPercent" in item.props) item.props.backdropPercent = 0;
        instances.push(...withBox([{ ...item, kind }]));
      }
    const files = await atRest(instances, size);
    for (const [n, { name, kind }] of instances.entries()) {
      const box = drawn(files[n]),
        edge = Math.min(size.width, size.height) * 0.02;
      assert.ok(
        box.count > 100 &&
          box.left >= edge &&
          box.top >= edge &&
          box.right < size.width - edge &&
          box.bottom < size.height - edge,
        `${name}, ${kind}: ${JSON.stringify(box)}`,
      );
    }
  });

test("an Arabic text turns the layout around", async () => {
  const lowerThird = components.find(({ name }) => name === "lower-third"),
    progress = components.find(({ name }) => name === "progress-bar"),
    instances = [
      sample(lowerThird),
      sample(lowerThird, true),
      ...[false, true].map((arabic) => {
        const item = sample(progress, arabic);
        // Only the filled part is on the picture.
        return { ...item, props: { ...item.props, trackColor: BACKGROUND, textColor: BACKGROUND } };
      }),
    ],
    [english, arabic, fromLeft, fromRight] = (await atRest(instances, SIZES["16:9"])).map(drawn);
  for (const [left, right] of [
    [english, arabic],
    [fromLeft, fromRight],
  ]) {
    assert.ok(left.left < 60 && left.right < 560, JSON.stringify(left));
    assert.ok(right.right > 580 && right.left > 80, JSON.stringify(right));
  }
});

test("the title font of a project replaces the font of a component", async () => {
  const [animated] = pack,
    draw = async (options) =>
      readFile((await atRest([sample(animated)], SIZES["16:9"], options))[0]);
  const own = await draw();
  assert.ok(own.equals(await draw({ fontRolesV1: { titles: "montserrat" } })));
  assert.ok(!own.equals(await draw({ fontRolesV1: { titles: "inter" } })));
});
