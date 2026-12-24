import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Internals } from "remotion";
import {
  AddZoom,
  ReframeTimeline,
  Timeline,
  applyCommand,
  frameTime,
  parseSubjectTrack,
  pictureBox,
  planReframe,
  planZoom,
  timelineVersion,
  zoomAt,
  frameRate,
  type ReframeAspect,
  type ZoomPlanInput,
  type ZoomV1,
} from "@editagent/domain";
import type { TimelineInput } from "../application/ports.js";
import { outputTiming } from "../application/render-profile.js";
import { projectFontIds } from "../application/render-text.js";
import { UnsupportedRenderFeatureError, renderEngine } from "../application/strategy-selection.js";
import { mapTimeline } from "../application/timeline-mapping.js";
import { TimelineComposition, type TimelineCompositionProps } from "../composition/timeline.js";
import { parseRenderInput, TimelineRenderContractError } from "./contract.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import { timelineFixture } from "./timeline-mapping.test.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const rate = frameRate(30n, 1n);
const HD = { width: 1920, height: 1080 };
/** The head in the still source, in source pixels. */
const HEAD = { x: 1200, y: 240, width: 240, height: 300 };
/** Left edge of a head that walks to the left, at a source time. */
const walking = (us: number) => HEAD.x - (us * 200) / 1e6;
type Crop = ReframeAspect | null;
/** One still of three seconds, cropped and then zoomed for one second as the tools would do it. The
 * clip starts at 0.5 s and shows the source from 1 s, so that both clocks matter. */
function zoomed(
  crop: Crop,
  change: Partial<ZoomPlanInput> = {},
  options: { walks?: boolean; noSubject?: "center" | "blur" } = {},
): TimelineInput {
  const input = timelineFixture(),
    before = input.props.timeline,
    clip = before.tracks[0]!.clips[0]!;
  Object.assign(before.composition, HD, { durationUs: "2500000" });
  Object.assign(before.sources[0]!, { kind: "image", durationUs: "4000000" });
  before.sources.length = before.tracks.length = 1;
  before.tracks[0]!.transitions = [];
  Object.assign(clip, { inPoint: "1000000", outPoint: "3000000", timelineStartUs: "500000" });
  before.tracks[0]!.clips = [clip];
  let timeline = Timeline.restore(before);
  const track = parseSubjectTrack({
    schemaVersion: "1.0.0",
    assetId: clip.sourceId,
    sourceSha256: "a".repeat(64),
    sourceDurationUs: "4000000",
    ...HD,
    producer: { name: "synthetic", version: "1.0.0" },
    segments: [
      {
        startUs: "0",
        endUs: "4000000",
        observations: [0, 4000000].map((at) => ({
          atUs: String(at),
          ...HEAD,
          ...(options.walks ? { x: walking(at) } : {}),
          confidence: 0.9,
        })),
      },
    ],
  });
  const reframe =
    crop &&
    planReframe({
      track: options.noSubject ? null : track,
      inPoint: 1000000n,
      outPoint: 3000000n,
      aspect: crop,
      frameRate: timeline.composition.frameRate,
      noSubject: options.noSubject ?? "blur",
    });
  if (reframe)
    timeline = applyCommand(
      timeline,
      ReframeTimeline(id(50), timeline.id, {
        aspect: crop,
        clips: [{ clipId: clip.id, effectId: id(51), reframe }],
      }),
    ).timeline;
  const zoom = planZoom({
    startUs: "1500000",
    endUs: "2500000",
    easeInUs: "400000",
    easeOutUs: "0",
    easing: "ease-in-out",
    intensity: 1.6,
    track,
    reframe,
    composition: timeline.composition,
    point: null,
    ...change,
  });
  input.props.timeline = applyCommand(
    timeline,
    AddZoom(id(52), timeline.id, { clipId: clip.id, effectId: id(53), zoom }),
  ).timeline.toSnapshot();
  return input;
}

/** The markup of the real composition at one frame, without a browser. */
function markup(input: TimelineInput, frame: number, profile: "preview" | "final" = "final") {
  const plan = mapTimeline(input),
    { width, height } = outputTiming({ ...input, profile }),
    { durationInFrames } = plan.timing,
    config = { id: "t", width, height, fps: 30, durationInFrames, defaultProps: {}, props: {} };
  const props: TimelineCompositionProps = {
    ...{ width, height, fps: 30, durationInFrames, plan, components: [] },
    audioMix: null,
    textFaces: null,
    assets: [
      { sourceId: input.props.timeline.sources[0]!.id, name: "still.png", kind: "image" },
    ] as unknown as TimelineCompositionProps["assets"],
    captionStyle: input.props.captionStyle,
    background: "#000000",
  };
  const contexts = [
    [Internals.CanUseRemotionHooksProvider, {}],
    [
      Internals.CompositionManager.Provider,
      {
        value: {
          compositions: [{ ...config, component: TimelineComposition }],
          folders: [],
          currentCompositionMetadata: config,
          canvasContent: { type: "composition", compositionId: "t" },
        },
      },
    ],
    [Internals.VideoProvider, {}],
    [
      Internals.TimelineContext.Provider,
      { value: { frame: { t: frame }, playing: false, playbackRate: 1 } },
    ],
  ] as unknown as readonly (readonly [React.FC, object])[];
  return renderToStaticMarkup(
    contexts.reduceRight<React.ReactElement>(
      (child, [provider, value]) => h(provider, value, child),
      h(TimelineComposition, props),
    ),
  );
}
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Where the CSS puts the whole source picture, in output pixels, for every image from back to
 * front. It knows only the few properties that the composition uses for pictures. */
function pictures(html: string, output: { width: number; height: number }): Rect[] {
  const stack: Rect[] = [{ x: 0, y: 0, ...output }],
    found: Rect[] = [];
  for (const [, close, tag, attributes] of html.matchAll(/<(\/?)(\w+)([^>]*)>/g)) {
    if (close) {
      stack.pop();
      continue;
    }
    const parent = stack.at(-1)!,
      style = Object.fromEntries(
        (/style="([^"]*)"/.exec(attributes!)?.[1] ?? "")
          .split(";")
          .filter(Boolean)
          .map((rule) => [rule.slice(0, rule.indexOf(":")), rule.slice(rule.indexOf(":") + 1)]),
      ) as Record<string, string | undefined>;
    const length = (value: string | undefined, of: number, otherwise: number) =>
      value === undefined
        ? otherwise
        : value.endsWith("%")
          ? (parseFloat(value) / 100) * of
          : parseFloat(value);
    const box = {
      x: parent.x + length(style.left, parent.width, 0),
      y: parent.y + length(style.top, parent.height, 0),
      width: length(style.width, parent.width, parent.width),
      height: length(style.height, parent.height, parent.height),
    };
    // Either a zoom, or the scale from the composition to the output size of a profile.
    const transform = style.transform ?? "none",
      zoom = /^translate\((.+)%, ?(.+)%\) scale\((.+)\)$/.exec(transform)?.slice(1).map(Number),
      fit = /^scale\((.+), ?(.+)\)$/.exec(transform)?.slice(1).map(Number);
    if (zoom || fit) {
      assert.equal(style["transform-origin"], "0 0");
      const [left, top, across, down] = zoom ? [...zoom, zoom[2]!] : [0, 0, ...fit!];
      box.x += (left! / 100) * box.width;
      box.y += (top! / 100) * box.height;
      box.width *= across!;
      box.height *= down!;
    } else if (transform !== "none") {
      // The blurred copy grows around its center.
      const grow = Number(/^scale\(([\d.]+)\)$/.exec(transform)![1]);
      box.x -= ((grow - 1) * box.width) / 2;
      box.y -= ((grow - 1) * box.height) / 2;
      box.width *= grow;
      box.height *= grow;
    }
    if (tag !== "img") {
      stack.push(box);
      continue;
    }
    const objectFit = style["object-fit"],
      ratios = [box.width / HD.width, box.height / HD.height] as const,
      [across, down] =
        objectFit === "fill"
          ? ratios
          : Array<number>(2).fill(
              objectFit === "cover" ? Math.max(...ratios) : Math.min(...ratios),
            ),
      [width, height] = [HD.width * across!, HD.height * down!];
    found.push({
      x: box.x + (box.width - width) / 2,
      y: box.y + (box.height - height) / 2,
      width,
      height,
    });
  }
  return found;
}
/** Draws the front picture as text: a grid of 16 by 9 lettered fields with a head on it. */
function draw(input: TimelineInput, frame: number, columns: number, rows: number): string[] {
  const { width, height } = outputTiming({ ...input, profile: "final" }),
    picture = pictures(markup(input, frame), { width, height }).at(-1)!;
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_, column) => {
      const u = (((column + 0.5) / columns) * width - picture.x) / picture.width,
        v = (((row + 0.5) / rows) * height - picture.y) / picture.height,
        [x, y] = [u * HD.width, v * HD.height];
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return " ";
      if (x >= HEAD.x && x < HEAD.x + HEAD.width && y >= HEAD.y && y < HEAD.y + HEAD.height)
        return "@";
      return String.fromCharCode(97 + ((Math.floor(u * 16) + 3 * Math.floor(v * 9)) % 26));
    }).join(""),
  );
}
const headIn = (picture: Rect, x = HEAD.x): Rect => ({
  x: picture.x + (x / HD.width) * picture.width,
  y: picture.y + (HEAD.y / HD.height) * picture.height,
  width: (HEAD.width / HD.width) * picture.width,
  height: (HEAD.height / HD.height) * picture.height,
});
/** `@` is the head. The other letters name the fields of the source, so they show the crop. */
const SNAPSHOTS = {
  plain: {
    FIRST: [
      "aabbccddeeffgghhiijjkkllmmnnoopp",
      "ddeeffgghhiijjkkllmmnnooppqqrrss",
      "gghhiijjkkllmmnnoopp@@@@ssttuuvv",
      "jjkkllmmnnooppqqrrss@@@@vvwwxxyy",
      "mmnnooppqqrrssttuuvvwwxxyyzzaabb",
      "ppqqrrssttuuvvwwxxyyzzaabbccddee",
      "ssttuuvvwwxxyyzzaabbccddeeffgghh",
      "vvwwxxyyzzaabbccddeeffgghhiijjkk",
      "yyzzaabbccddeeffgghhiijjkkllmmnn",
    ],
    HALFWAY: [
      "fggghhiiijjjkklllmmnnnoooppqqqrr",
      "fggghhiiijjjkklllmmnnnoooppqqqrr",
      "ijjjkklllmmmnnooopp@@@@@@sstttuu",
      "lmmmnnooopppqqrrrss@@@@@@vvwwwxx",
      "opppqqrrrsssttuuuvv@@@@@@yyzzzaa",
      "opppqqrrrsssttuuuvvwwwxxxyyzzzaa",
      "rsssttuuuvvvwwxxxyyzzzaaabbcccdd",
      "uvvvwwxxxyyyzzaaabbcccdddeefffgg",
      "xyyyzzaaabbbccdddeefffggghhiiijj",
    ],
    PEAK: [
      "hhhiiijjjkkkllllmmmnnnooopppqqqq",
      "kkklllmmmnnnooooppp@@@@@@ssstttt",
      "kkklllmmmnnnooooppp@@@@@@ssstttt",
      "nnnooopppqqqrrrrsss@@@@@@vvvwwww",
      "qqqrrrssstttuuuuvvv@@@@@@yyyzzzz",
      "qqqrrrssstttuuuuvvvwwwxxxyyyzzzz",
      "tttuuuvvvwwwxxxxyyyzzzaaabbbcccc",
      "tttuuuvvvwwwxxxxyyyzzzaaabbbcccc",
      "wwwxxxyyyzzzaaaabbbcccdddeeeffff",
    ],
    LAST: [
      "hhhiiijjjkkkllllmmmnnnooopppqqqq",
      "kkklllmmmnnnooooppp@@@@@@ssstttt",
      "kkklllmmmnnnooooppp@@@@@@ssstttt",
      "nnnooopppqqqrrrrsss@@@@@@vvvwwww",
      "qqqrrrssstttuuuuvvv@@@@@@yyyzzzz",
      "qqqrrrssstttuuuuvvvwwwxxxyyyzzzz",
      "tttuuuvvvwwwxxxxyyyzzzaaabbbcccc",
      "tttuuuvvvwwwxxxxyyyzzzaaabbbcccc",
      "wwwxxxyyyzzzaaaabbbcccdddeeeffff",
    ],
    AFTER: [
      "aabbccddeeffgghhiijjkkllmmnnoopp",
      "ddeeffgghhiijjkkllmmnnooppqqrrss",
      "gghhiijjkkllmmnnoopp@@@@ssttuuvv",
      "jjkkllmmnnooppqqrrss@@@@vvwwxxyy",
      "mmnnooppqqrrssttuuvvwwxxyyzzaabb",
      "ppqqrrssttuuvvwwxxyyzzaabbccddee",
      "ssttuuvvwwxxyyzzaabbccddeeffgghh",
      "vvwwxxyyzzaabbccddeeffgghhiijjkk",
      "yyzzaabbccddeeffgghhiijjkkllmmnn",
    ],
  },
  cropped: {
    FIRST: [
      "iijjjkkkkllllmmmnn",
      "iijjjkkkkllllmmmnn",
      "llmmmnnnnoooopppqq",
      "llmmmnnnnoooopppqq",
      "ooppp@@@@@@@@ssstt",
      "rrsss@@@@@@@@vvvww",
      "rrsss@@@@@@@@vvvww",
      "uuvvv@@@@@@@@yyyzz",
      "uuvvvwwwwxxxxyyyzz",
      "xxyyyzzzzaaaabbbcc",
      "xxyyyzzzzaaaabbbcc",
      "aabbbccccddddeeeff",
      "ddeeeffffgggghhhii",
      "ddeeeffffgggghhhii",
      "gghhhiiiijjjjkkkll",
      "gghhhiiiijjjjkkkll",
    ],
    HALFWAY: [
      "jjjjkkkkklllllmmmm",
      "mmmmnnnnnooooopppp",
      "mmmmnnnnnooooopppp",
      "pppp@@@@@@@@@@ssss",
      "pppp@@@@@@@@@@ssss",
      "ssss@@@@@@@@@@vvvv",
      "ssss@@@@@@@@@@vvvv",
      "ssss@@@@@@@@@@vvvv",
      "vvvv@@@@@@@@@@yyyy",
      "vvvvwwwwwxxxxxyyyy",
      "yyyyzzzzzaaaaabbbb",
      "yyyyzzzzzaaaaabbbb",
      "bbbbcccccdddddeeee",
      "bbbbcccccdddddeeee",
      "eeeefffffggggghhhh",
      "eeeefffffggggghhhh",
    ],
    PEAK: [
      "mmmnnnnnnooooooppp",
      "mmmnnnnnnooooooppp",
      "ppp@@@@@@@@@@@@sss",
      "ppp@@@@@@@@@@@@sss",
      "ppp@@@@@@@@@@@@sss",
      "sss@@@@@@@@@@@@vvv",
      "sss@@@@@@@@@@@@vvv",
      "sss@@@@@@@@@@@@vvv",
      "vvv@@@@@@@@@@@@yyy",
      "vvvwwwwwwxxxxxxyyy",
      "vvvwwwwwwxxxxxxyyy",
      "yyyzzzzzzaaaaaabbb",
      "yyyzzzzzzaaaaaabbb",
      "yyyzzzzzzaaaaaabbb",
      "bbbccccccddddddeee",
      "bbbccccccddddddeee",
    ],
    LAST: [
      "mmmnnnnnnooooooppp",
      "mmmnnnnnnooooooppp",
      "ppp@@@@@@@@@@@@sss",
      "ppp@@@@@@@@@@@@sss",
      "ppp@@@@@@@@@@@@sss",
      "sss@@@@@@@@@@@@vvv",
      "sss@@@@@@@@@@@@vvv",
      "sss@@@@@@@@@@@@vvv",
      "vvv@@@@@@@@@@@@yyy",
      "vvvwwwwwwxxxxxxyyy",
      "vvvwwwwwwxxxxxxyyy",
      "yyyzzzzzzaaaaaabbb",
      "yyyzzzzzzaaaaaabbb",
      "yyyzzzzzzaaaaaabbb",
      "bbbccccccddddddeee",
      "bbbccccccddddddeee",
    ],
    AFTER: [
      "iijjjkkkkllllmmmnn",
      "iijjjkkkkllllmmmnn",
      "llmmmnnnnoooopppqq",
      "llmmmnnnnoooopppqq",
      "ooppp@@@@@@@@ssstt",
      "rrsss@@@@@@@@vvvww",
      "rrsss@@@@@@@@vvvww",
      "uuvvv@@@@@@@@yyyzz",
      "uuvvvwwwwxxxxyyyzz",
      "xxyyyzzzzaaaabbbcc",
      "xxyyyzzzzaaaabbbcc",
      "aabbbccccddddeeeff",
      "ddeeeffffgggghhhii",
      "ddeeeffffgggghhhii",
      "gghhhiiiijjjjkkkll",
      "gghhhiiiijjjjkkkll",
    ],
  },
};
/** The zoom starts at source 1.5 s, which is frame 30, and ends after frame 59. */
const [FIRST, HALFWAY, PEAK, LAST, AFTER] = [30, 36, 45, 59, 60];

test("US-311: frames at the start, middle and end of a zoom, alone and inside a crop", () => {
  const snapshot = (input: TimelineInput, columns: number, rows: number) =>
    Object.fromEntries(
      Object.entries({ FIRST, HALFWAY, PEAK, LAST, AFTER }).map(([name, frame]) => [
        name,
        draw(input, frame, columns, rows),
      ]),
    );
  assert.deepEqual(snapshot(zoomed(null), 32, 9), SNAPSHOTS.plain);
  assert.deepEqual(snapshot(zoomed("9:16"), 18, 16), SNAPSHOTS.cropped);
});

const near = (a: number, b: number, name: string) =>
  assert.ok(Math.abs(a - b) < 1e-6, `${name}: ${a} ${b}`);
const inside = (box: Rect, out: { width: number; height: number }, name: string) =>
  assert.ok(
    box.x >= 0 && box.y >= 0 && box.x + box.width <= out.width && box.y + box.height <= out.height,
    `${name}: ${JSON.stringify(box)}`,
  );

test("US-311: the magnification of every frame follows the easing, in preview and final", () => {
  for (const crop of [null, "9:16", "1:1", "16:9"] as const) {
    const input = zoomed(crop, { easeOutUs: "300000" }),
      zoom = input.props.timeline.tracks[0]!.clips[0]!.effects.find((e) => e.kind === "zoom")!
        .value as ZoomV1,
      sizes = (["final", "preview"] as const).map((profile) => outputTiming({ ...input, profile })),
      [final, preview] = sizes as [(typeof sizes)[0], (typeof sizes)[0]],
      still = pictures(markup(input, FIRST - 1), final).at(-1)!;
    for (let frame = FIRST - 1; frame <= AFTER; frame++) {
      const picture = pictures(markup(input, frame), final).at(-1)!,
        small = pictures(markup(input, frame, "preview"), preview).at(-1)!,
        // Frame 15 shows source time 1 s.
        view = zoomAt(zoom, 1000000 + Number(frameTime(BigInt(frame), rate)) - 500000);
      near(picture.width / still.width, view?.scale ?? 1, `${crop} ${frame}`);
      assert.equal(view === null, frame < FIRST || frame >= AFTER);
      for (const key of ["x", "width"] as const)
        near(picture[key] / final.width, small[key] / preview.width, `${crop} ${frame} ${key}`);
      for (const key of ["y", "height"] as const)
        near(picture[key] / final.height, small[key] / preview.height, `${crop} ${frame} ${key}`);
      inside(headIn(picture), final, `${crop} ${frame}`);
    }
    near(
      pictures(markup(input, PEAK), final).at(-1)!.width / still.width,
      1000000 / zoom.window.size,
      "peak",
    );
  }
});

test("US-311: a head that walks stays whole on screen, and no frame shows a border", () => {
  for (const crop of ["9:16", "1:1", "16:9", null] as const) {
    const input = zoomed(crop, { intensity: 2.5 }, { walks: true }),
      final = outputTiming({ ...input, profile: "final" }),
      seen = new Set<number>();
    for (let frame = FIRST; frame < AFTER; frame++) {
      const picture = pictures(markup(input, frame), final).at(-1)!,
        at = 500000 + Number(frameTime(BigInt(frame), rate));
      inside(headIn(picture, walking(at)), final, `${crop} ${frame}`);
      assert.ok(picture.x <= 1e-6 && picture.x + picture.width >= final.width - 1e-6);
      assert.ok(picture.y <= 1e-6 && picture.y + picture.height >= final.height - 1e-6);
      seen.add(picture.width);
    }
    assert.ok(seen.size > 5, `${crop} zooms`);
  }
});

test("US-311: the planner and the renderer agree on where the picture is", () => {
  for (const [crop, options] of [
    [null, {}],
    ["9:16", {}],
    ["1:1", { walks: true }],
    ["9:16", { noSubject: "center" }],
    ["9:16", { noSubject: "blur" }],
    ["1:1", { noSubject: "blur" }],
  ] as const) {
    const input = zoomed(crop, {}, options),
      final = outputTiming({ ...input, profile: "final" }),
      { composition, tracks } = input.props.timeline,
      path = tracks[0]!.clips[0]!.effects.find((e) => e.kind === "reframe")?.value ?? null;
    // Before the zoom, so that only the layout under it counts.
    for (const frame of [15, 22, 29]) {
      const drawn = pictures(markup(input, frame), final),
        at = 500000 + Number(frameTime(BigInt(frame), rate)),
        planned = pictureBox(path, HD, composition, at),
        picture = drawn.at(-1)!;
      near(picture.x, planned.left * final.width, "left");
      near(picture.y, planned.top * final.height, "top");
      near(picture.width, (planned.right - planned.left) * final.width, "width");
      near(picture.height, (planned.bottom - planned.top) * final.height, "height");
    }
  }
});

test("US-311: a zoom also magnifies the blurred copy behind a picture", () => {
  const input = zoomed("9:16", {}, { noSubject: "blur" }),
    final = outputTiming({ ...input, profile: "final" }),
    [before, peak] = [FIRST, PEAK].map((frame) => pictures(markup(input, frame), final)) as [
      Rect[],
      Rect[],
    ];
  assert.deepEqual([before.length, peak.length], [2, 2]);
  const [copy, picture] = [0, 1].map((i) => peak[i]!.width / before[i]!.width) as [number, number];
  near(copy, picture, "same zoom");
  assert.ok(picture > 1.5);
});

test("US-311: a zoomed timeline is a valid job that only Remotion renders", async () => {
  for (const crop of [null, "9:16"] as const) {
    const input = zoomed(crop);
    assert.deepEqual(parseRenderInput(JSON.parse(JSON.stringify(input))), input);
    assert.equal(renderEngine(input), "remotion");
    await assert.rejects(
      renderFfmpegCut(input, [], "/nonexistent", new AbortController().signal, () => {}),
      UnsupportedRenderFeatureError,
    );
  }
  await assert.rejects(
    renderFfmpegCut(zoomed(null), [], "/nonexistent", new AbortController().signal, () => {}),
    (error: unknown) => error instanceof UnsupportedRenderFeatureError && error.feature === "zoom",
  );
  assert.ok(mapTimeline(timelineFixture()).clips.every((m) => !("zooms" in m)));
});

test("US-311: one job takes a crop, a zoom, a caption in a project font and a ducked mix", () => {
  const [bed, captions, music, font] = [id(60), id(61), id(62), id(63)];
  const plain = zoomed("9:16"),
    input = structuredClone(plain),
    { timeline } = input.props,
    [picture] = timeline.tracks,
    clip = { ...picture!.clips[0]!, inPoint: "0", outPoint: "2500000", timelineStartUs: "0" };
  // The still brings the picture. The speaker is heard on a track of their own.
  const speaker = id(64),
    sound = (n: number, trackId: string, sourceId: string) => ({
      ...{ id: trackId, timelineId: timeline.id, kind: "audio" as const, transitions: [] },
      clips: [{ ...clip, id: id(n), trackId, kind: "audio" as const, sourceId, effects: [] }],
    });
  for (const source of [speaker, music])
    timeline.sources.push({ id: source, kind: "video", durationUs: "2500000" });
  timeline.tracks.push(sound(65, id(66), speaker), sound(67, bed, music), {
    ...{ id: captions, timelineId: timeline.id, kind: "caption", transitions: [] },
    clips: [
      {
        ...{ ...clip, id: id(68), trackId: captions, kind: "caption", effects: [] },
        ...{ sourceId: null, text: "Hello مرحبا" },
      },
    ],
  });
  timeline.fontRolesV1 = { captions: font };
  timeline.audioMixV1 = {
    schemaVersion: "1.0.0",
    voiceGainDb: 3,
    music: {
      ...{ trackId: bed, gainDb: -6, fadeInUs: "0", fadeOutUs: "500000" },
      ducking: {
        ...{ separationDb: 18, attackUs: "100000", releaseUs: "300000" },
        speech: [
          {
            ...{ assetId: speaker, sourceSha256: "a".repeat(64), documentSha256: "b".repeat(64) },
            regions: [{ startUs: "500000", endUs: "1500000" }],
          },
        ],
      },
    },
  };
  const job: TimelineInput = {
    ...input,
    loudness: { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 },
  };
  assert.equal(timelineVersion(Timeline.restore(timeline)), "1.6.0");
  assert.deepEqual(parseRenderInput(JSON.parse(JSON.stringify(job))), job);
  assert.equal(renderEngine(job), "remotion");
  assert.deepEqual(projectFontIds(job), [font]);

  // No part loses its own checks next to the others.
  for (const change of [
    (t) => (t.audioMixV1!.music!.ducking!.separationDb = 3),
    (t) => (t.fontRolesV1 = { captions: "../a.ttf" }),
    (t) => Object.assign(t.tracks[0]!.clips[0]!.effects.at(-1)!.value, { css: "scale(9)" }),
  ] as ((t: typeof timeline) => void)[]) {
    const bad = structuredClone(job);
    change(bad.props.timeline);
    assert.throws(() => parseRenderInput(bad), /render contract/);
  }

  // The mix keeps its gains, and the zoom magnifies the picture but not the caption.
  const plan = mapTimeline(job),
    gain = (db: number) => 10 ** (db / 20);
  assert.deepEqual(plan.audioMixV1, timeline.audioMixV1);
  assert.deepEqual(
    plan.clips.map((m) => [m.clip.kind, m.zooms?.length ?? 0]),
    [
      ["video", 1],
      ["audio", 0],
      ["audio", 0],
      ["caption", 0],
    ],
  );
  assert.deepEqual(
    plan.clips.slice(1, 3).map((m) => m.volume.toFixed(6)),
    [gain(3).toFixed(6), gain(-6).toFixed(6)],
  );
  const final = outputTiming({ ...job, profile: "final" }),
    caption = (frame: number) => {
      const html = markup(job, frame),
        after = html.slice(html.lastIndexOf("<img"));
      assert.match(after, /Hello مرحبا/);
      assert.doesNotMatch(after, /scale\(/);
      return after.slice(after.indexOf("justify-content"));
    };
  assert.notDeepEqual(
    pictures(markup(job, PEAK), final),
    pictures(markup(job, FIRST - 1), final),
    "The picture zooms",
  );
  for (const frame of [FIRST - 1, FIRST, HALFWAY, PEAK, LAST, AFTER]) {
    assert.deepEqual(
      pictures(markup(job, frame), final),
      pictures(markup(plain, frame), final),
      `frame ${frame}`,
    );
    assert.equal(caption(frame), caption(FIRST - 1), `caption in frame ${frame}`);
  }
});

test("US-311: a tampered zoom is rejected before a browser starts", () => {
  for (const [change, error] of [
    [{ css: "url(file:///etc/passwd)" }, /render contract/],
    [{ easing: "steps(1)" }, /render contract/],
    [{ intensity: 100 }, /render contract/],
    [{ window: { x: 0, y: 0, size: 1 } }, /render contract/],
    [{ endUs: "1500000" }, TimelineRenderContractError],
    [{ window: { x: 600000, y: 0, size: 700000 } }, TimelineRenderContractError],
    // It magnifies more than the recorded intensity.
    [{ intensity: 1.2 }, TimelineRenderContractError],
  ] as const) {
    const input = zoomed(null);
    Object.assign(input.props.timeline.tracks[0]!.clips[0]!.effects[0]!.value, change);
    assert.throws(() => parseRenderInput(input), error, JSON.stringify(change));
  }
});
