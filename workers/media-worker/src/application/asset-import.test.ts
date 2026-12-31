import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Asset,
  AssetConflict,
  type AssetId,
  type AssetRepository,
  type AssetTechnical,
  instant,
  matchesAssetQuery,
} from "@editagent/domain";
import { AssetPackInvalid, parseAssetPack } from "./asset-pack.js";
import { inspectIcon } from "./icon-svg.js";
import {
  type AssetImportDependencies,
  AssetRejected,
  importAssetPack,
} from "./import-asset-pack.js";
import { loopIsContinuous, MUSIC_LOOP_RATE } from "./music-loop.js";
import { MediaRejected } from "./validate-media.js";

const LICENSE = { kind: "spdx", id: "CC-BY-4.0", attribution: "Song by A" };
const ASSET = {
  file: "music/a.m4a",
  category: "music",
  name: "A",
  tags: ["loop"],
  music: { bpm: 90, moods: ["calm"] },
  license: LICENSE,
  source: { name: "stock", url: "https://stock.example/a" },
};
const pack = (...assets: object[]) => ({ schemaVersion: 1, name: "Pack", assets });
const invalid = (asset: object, message?: RegExp) =>
  assert.throws(
    () => parseAssetPack(pack({ ...ASSET, ...asset }), "curated"),
    (error: unknown) =>
      error instanceof AssetPackInvalid && (message === undefined || message.test(error.message)),
    JSON.stringify(asset),
  );

test("US-411 a pack with one unlicensed asset is refused as a whole", () => {
  assert.equal(parseAssetPack(pack(ASSET), "curated")[0]!.details.license.id, "CC-BY-4.0");
  invalid({ license: undefined }, /license/);
  invalid({ license: null }, /license/);
  invalid({ license: { kind: "spdx", id: "CC-BY-NC-4.0", attribution: "A" } }, /SPDX/);
  invalid({ license: { kind: "spdx", id: "CC-BY-4.0" } }, /attribution/);
  invalid({ license: { kind: "named", id: "unknown", url: "https://a.example" } }, /license/);
  for (const id of ["CC-BY-NC-4.0", "CC0-1.0", "Editorial use only", "not specified", "-"])
    invalid(
      { license: { kind: "named", id, url: "https://a.example/x", attribution: "A" } },
      /\/assets\/0 .*license/,
    );
  invalid({ source: undefined }, /source/);
  assert.throws(
    () => parseAssetPack(pack(ASSET, { ...ASSET, license: undefined }), "curated"),
    /\/assets\/1 .*license/,
  );
});

test("US-411 a manifest cannot raise its own trust", () => {
  invalid({ trustLevel: "first_party" }, /additional/);
  invalid({ source: { name: "project-generated" } }, /first-party/);
  assert.throws(() => parseAssetPack(pack(ASSET), "first_party"), /first-party/);
});

test("US-411 manifest paths stay inside the pack", () => {
  for (const file of [
    "../a.m4a",
    "music/../../a.m4a",
    "music/..",
    "./a.m4a",
    "/etc/passwd",
    "music//a.m4a",
    "music\\a.m4a",
    "C:/a.m4a",
    "file:///etc/passwd",
    "https://a.example/a.m4a",
    "a\u0000.m4a",
    "a\n",
    "-i",
    ".hidden",
    "",
    "a".repeat(201),
  ])
    invalid({ file }, /\/assets\/0\/file/);
});

test("US-411 other manifest shapes are refused", () => {
  for (const document of [null, [], {}, { ...pack(ASSET), schemaVersion: 2 }, pack()])
    assert.throws(() => parseAssetPack(document, "curated"), AssetPackInvalid);
  invalid({ category: "font" });
  invalid({ music: undefined }, /tempo/);
  invalid({ tags: ["Not A Slug"] }, /tags/);
  assert.throws(
    () => parseAssetPack(pack(...Array.from({ length: 1001 }, () => ASSET)), "curated"),
    AssetPackInvalid,
  );
});

const SOUND: AssetTechnical = {
  mimeType: "audio/mp4",
  durationUs: 1_000_000n,
  width: null,
  height: null,
  videoCodec: null,
  audioCodec: "aac",
  sampleRate: 48_000,
  audioChannels: 2,
};

const PICTURE: AssetTechnical = {
  mimeType: "video/mp4",
  durationUs: 4_000_000n,
  width: 1280,
  height: 720,
  videoCodec: "h264",
  audioCodec: null,
  sampleRate: null,
  audioChannels: null,
};

/** Files are named by their content: "x-1.m4a" and "x-2.m4a" both hold "x". */
function world(options: { hideFirstLookups?: number } = {}) {
  const rows: Asset[] = [];
  const log: string[] = [];
  const frames = new Map<AssetId, Uint8Array>();
  let lookups = 0;
  let ids = 0;
  const hash = (file: string) =>
    Buffer.from(file.split("-")[0]!).toString("hex").padEnd(64, "0").slice(0, 64);
  const assets: AssetRepository = {
    find: async (id) => rows.find((row) => row.id === id) ?? null,
    findByContent: async (sha) =>
      ++lookups <= (options.hideFirstLookups ?? 0)
        ? null
        : (rows.find((row) => row.contentSha256 === sha) ?? null),
    search: async (query) => rows.filter((row) => matchesAssetQuery(row.details, query)),
    save: async (asset) => {
      if (rows.some((row) => row.contentSha256 === asset.contentSha256)) throw new AssetConflict();
      rows.push(asset);
    },
  };
  const deps: AssetImportDependencies = {
    assets,
    files: {
      stage: async (file) => {
        if (file.startsWith("missing")) throw new AssetRejected("file_missing");
        log.push(`stage ${file}`);
        return {
          filePath: `/staged/${file}`,
          contentSha256: hash(file),
          byteSize: 10,
          release: async () => void log.push(`release ${file}`),
        };
      },
    },
    validator: {
      validate: async (category, filePath) => {
        if (filePath.includes("corrupt")) throw new MediaRejected("corrupt_media");
        if (category === "broll") return { technical: PICTURE, validator: "test" };
        if (filePath.includes("long"))
          return { technical: { ...SOUND, durationUs: 24_000_000n }, validator: "test" };
        return {
          technical: filePath.includes("silent") ? { ...SOUND, audioCodec: null } : SOUND,
          validator: "test",
        };
      },
    },
    objects: { put: async (asset) => void log.push(`put ${asset.storageKey}`) },
    capture: {
      capture: async (filePath, durationUs) => {
        if (filePath.includes("dark")) throw new MediaRejected("decode_validation_failed");
        log.push(`capture ${filePath} ${durationUs}`);
        return Uint8Array.of(1, 2, 3);
      },
    },
    frames: {
      has: async (id) => frames.has(id),
      save: async (id, pixels) => {
        assert.ok(rows.some((row) => row.id === id));
        if (!frames.has(id)) frames.set(id, pixels);
      },
    },
    music: {
      sample: async (filePath, { startUs, lengthUs }) => {
        log.push(`sample ${filePath} ${startUs}+${lengthUs}`);
        const count = (2 * Number(lengthUs) * MUSIC_LOOP_RATE) / 1e6;
        return new Int16Array(count).fill(filePath.includes("intro") && !startUs ? 0 : 5000);
      },
    },
    now: () => instant(5n),
    newId: () => `018f6b6e-7c3a-7b2c-8d3e-${String(++ids).padStart(12, "0")}` as AssetId,
  };
  return { deps, rows, log, frames };
}
const entries = (...files: string[]) =>
  parseAssetPack(pack(...files.map((file) => ({ ...ASSET, file }))), "curated");
const signal = () => new AbortController().signal;

test("US-411 the same bytes are imported once, in one pack and in a second import", async () => {
  const { deps, rows, log } = world();
  const first = await importAssetPack(entries("x-1.m4a", "x-2.m4a", "y-1.m4a"), signal(), deps);
  assert.deepEqual(
    first.map(({ status }) => status),
    ["imported", "duplicate", "imported"],
  );
  const again = await importAssetPack(entries("x-1.m4a", "y-1.m4a"), signal(), deps);
  assert.ok(again.every((r) => r.status === "duplicate" && r.sameRights));
  assert.equal(rows.length, 2);
  assert.equal(log.filter((line) => line.startsWith("put")).length, 2);
  assert.equal(
    log.filter((line) => line.startsWith("stage")).length,
    log.filter((line) => line.startsWith("release")).length,
  );
});

test("US-411 concurrent imports of the same bytes end with one asset", async () => {
  // Both imports look before either saves, so only the unique constraint can decide.
  const { deps, rows } = world({ hideFirstLookups: 2 });
  const results = await Promise.all([
    importAssetPack(entries("x-1.m4a"), signal(), deps),
    importAssetPack(entries("x-2.m4a"), signal(), deps),
  ]);
  assert.deepEqual(results.map(([r]) => r!.status).sort(), ["duplicate", "imported"]);
  assert.equal(rows.length, 1);
  for (const [result] of results)
    assert.equal(result!.status !== "rejected" && result!.asset.id, rows[0]!.id);
});

test("US-411 a duplicate keeps its first license and reports another claim", async () => {
  const { deps, rows } = world();
  await importAssetPack(entries("x-1.m4a"), signal(), deps);
  const claim = parseAssetPack(
    pack({ ...ASSET, file: "x-2.m4a", license: { kind: "spdx", id: "CC0-1.0" } }),
    "curated",
  );
  const [result] = await importAssetPack(claim, signal(), deps);
  assert.ok(result!.status === "duplicate" && !result!.sameRights);
  assert.equal(rows[0]!.details.license.id, "CC-BY-4.0");
});

test("FU-209R1 a duplicate reports another trust level and category", async () => {
  const { deps, rows } = world();
  await importAssetPack(entries("x-1.m4a"), signal(), deps);
  const again = parseAssetPack(
    pack({ ...ASSET, file: "x-2.m4a", category: "sound_effect", music: undefined }),
    "untrusted",
  );
  const [result] = await importAssetPack(again, signal(), deps);
  assert.ok(result!.status === "duplicate" && result!.sameRights);
  assert.deepEqual(result!.differences, [
    { field: "trust", kept: "curated", claimed: "untrusted" },
    { field: "category", kept: "music", claimed: "sound_effect" },
  ]);
  assert.equal(rows.length, 1);
  const [same] = await importAssetPack(entries("x-3.m4a"), signal(), deps);
  assert.ok(same!.status === "duplicate" && same!.differences.length === 0);
});

const looped = (file: string, startUs: number, endUs: number) =>
  parseAssetPack(
    pack({ ...ASSET, file, music: { ...ASSET.music, loop: { startUs, endUs } } }),
    "curated",
  );

test("US-414 a loop is stored only when its sound goes on without a hole", async () => {
  const { deps, rows, log } = world();
  const act = async (...of: Parameters<typeof looped>) =>
    (await importAssetPack(looped(...of), signal(), deps))[0]!;
  const refused = await act("longintro-1.m4a", 0, 19_200_000);
  assert.ok(refused.status === "rejected" && refused.code === "loop_not_continuous");
  assert.equal(rows.length, 0);
  assert.ok(!log.some((line) => line.startsWith("put")));
  assert.equal((await act("longintro-1.m4a", 1_000_000, 19_200_000)).status, "imported");
  assert.deepEqual(rows[0]!.details.music?.loop, { startUs: 1_000_000n, endUs: 19_200_000n });
  assert.deepEqual(log.filter((line) => line.startsWith("sample")).slice(-2), [
    "sample /staged/longintro-1.m4a 18200000+1250000",
    "sample /staged/longintro-1.m4a 1000000+1000000",
  ]);
  // A registered loop does not change, so the operator has to know.
  const again = await act("longintro-2.m4a", 0, 19_200_000);
  assert.ok(again.status === "duplicate");
  assert.deepEqual(again.differences, [
    { field: "loop", kept: "1000000-19200000", claimed: "0-19200000" },
  ]);
  // The file ends too soon after the loop. Only its measured length can tell, and no sound is decoded.
  const sampled = log.filter((line) => line.startsWith("sample")).length;
  const short = await act("long-1.m4a", 0, 23_800_000);
  assert.ok(short.status === "rejected" && short.code === "invalid_metadata");
  assert.equal(log.filter((line) => line.startsWith("sample")).length, sampled);
});

test("US-414 a loop that an older check stored is measured again only as a new asset", async () => {
  const { deps, rows } = world(),
    pack = looped("longintro-1.m4a", 0, 19_200_000),
    lenient = { sample: async () => new Int16Array(2.5 * MUSIC_LOOP_RATE).fill(5000) };
  const [old] = await importAssetPack(pack, signal(), { ...deps, music: lenient });
  assert.equal(old!.status, "imported");
  // A duplicate keeps the loop, and nothing tells the operator that it is bad.
  const [again] = await importAssetPack(pack, signal(), deps);
  assert.ok(again!.status === "duplicate" && again!.differences.length === 0);
  assert.ok(rows[0]!.details.music?.loop);
  rows.length = 0;
  const [anew] = await importAssetPack(pack, signal(), deps);
  assert.ok(anew!.status === "rejected" && anew!.code === "loop_not_continuous");
});

test("US-414 a manifest gives a loop as whole microseconds of a possible range", () => {
  const loop = (value: unknown) =>
    invalid({ music: { ...ASSET.music, loop: value } }, /\/assets\/0/);
  for (const value of [
    null,
    {},
    { startUs: 0 },
    { startUs: -1, endUs: 5_000_000 },
    { startUs: 0, endUs: 5_000_000.5 },
    { startUs: 0, endUs: "5000000" },
    { startUs: 0, endUs: 1_999_999 },
    { startUs: 5_000_000, endUs: 0 },
    { startUs: 0, endUs: 3_600_000_001 },
    { startUs: 0, endUs: 5_000_000, checked: true },
  ])
    loop(value);
});

/** Interleaved stereo. `end` starts a second before the end of the loop, `start` at its start. */
const tone = (seconds: number, height = 5000, right = 1) =>
  Int16Array.from({ length: 2 * Math.round(seconds * MUSIC_LOOP_RATE) }, (_, n) =>
    Math.round((n % 2 ? right : 1) * height * Math.sin((n >> 1) / 5)),
  );
const hole = (sound: Int16Array, from: number, to: number) =>
  Int16Array.from(sound).fill(
    0,
    2 * Math.round(from * MUSIC_LOOP_RATE),
    2 * Math.round(to * MUSIC_LOOP_RATE),
  );
const [end, start] = [tone(1.25), tone(1)];

test("US-414 the check of a loop hears silence, a jump in level and a short hole", () => {
  assert.ok(loopIsContinuous(end, start));
  // AAC decoders may give one sample less.
  assert.ok(loopIsContinuous(end.subarray(2), start.subarray(2)));
  assert.ok(loopIsContinuous(end, tone(1, 3000)));
  for (const [name, a, b] of [
    ["silence before the jump", tone(1.25, 0), start],
    ["silence after it", end, tone(1, 0)],
    ["silence on both sides", tone(1.25, 0), tone(1, 0)],
    ["half as loud", end, tone(1, 2000)],
    ["twice as loud", end, tone(1, 12000)],
    ["a hole after the start", end, hole(start, 0.1, 0.15)],
    ["a hole behind the end", hole(end, 1.2, 1.25), start],
    ["a file that ends", end.subarray(0, 2.2 * MUSIC_LOOP_RATE), start],
  ] as const)
    assert.ok(!loopIsContinuous(a, b), name);
});

test("QA-414R1-1 no hole is accepted next to a cut, wherever a frame puts it", () => {
  for (const [name, a, b] of [
    ["200 ms before the end", hole(end, 0.8, 0.999), start],
    ["the last 50 ms before the end", hole(end, 0.95, 1), start],
    ["across two windows of a fixed grid", hole(end, 0.8725, 0.9275), start],
    ["across the end of the loop", hole(end, 0.97, 1.03), start],
    ["across two windows after the start", end, hole(start, 0.0725, 0.1275)],
    // A repetition can start up to 200 ms late, and needs 200 ms of music from there.
    ["390 ms after the start", end, hole(start, 0.34, 0.39)],
  ] as const)
    assert.ok(!loopIsContinuous(a, b), name);
  // 30 ms on either side are no hole, but the cut makes 60 ms of them.
  const [left, right] = [hole(end, 0.97, 1), hole(start, 0, 0.03)];
  assert.ok(loopIsContinuous(left, start));
  assert.ok(loopIsContinuous(end, right));
  assert.ok(!loopIsContinuous(left, right));
  // The same with a cut that comes 100 ms late.
  assert.ok(!loopIsContinuous(hole(end, 1.07, 1.1), hole(start, 0.1, 0.13)));
  assert.ok(loopIsContinuous(end, hole(start, 0.5, 0.75)), "a rest after the cut");
});

test("QA-414R1-1 channels of opposite phase do not cancel each other", () => {
  const [wideEnd, wideStart] = [tone(1.25, 5000, -1), tone(1, 5000, -1)];
  assert.ok(loopIsContinuous(wideEnd, wideStart));
  assert.ok(loopIsContinuous(end, wideStart));
  assert.ok(!loopIsContinuous(hole(wideEnd, 0.8, 0.999), wideStart));
  assert.ok(!loopIsContinuous(wideEnd, hole(wideStart, 0.1, 0.15)));
});

test("US-411 a refused file leaves nothing and does not stop the others", async () => {
  const { deps, rows, log } = world();
  const template = { ...ASSET, category: "template", music: undefined, file: "t-1.json" };
  const results = await importAssetPack(
    [
      ...entries("missing-1.m4a", "corrupt-1.m4a", "silent-1.m4a"),
      ...parseAssetPack(pack(template), "curated"),
      ...entries("x-1.m4a"),
    ],
    signal(),
    deps,
  );
  assert.deepEqual(
    results.map((r) => (r.status === "rejected" ? r.code : r.status)),
    ["file_missing", "corrupt_media", "invalid_metadata", "unsupported_category", "imported"],
  );
  assert.equal(rows.length, 1);
  assert.equal(log.filter((line) => line.startsWith("put")).length, 1);
  assert.ok(log.includes("release corrupt-1.m4a"));
});

test("US-411 a storage failure or an abort stops the import without a row", async () => {
  const { deps, rows, log } = world();
  const broken = { ...deps, objects: { put: () => Promise.reject(new Error("storage down")) } };
  await assert.rejects(importAssetPack(entries("x-1.m4a"), signal(), broken), /storage down/);
  assert.equal(rows.length, 0);
  assert.ok(log.includes("release x-1.m4a"));
  await assert.rejects(importAssetPack(entries("x-1.m4a"), AbortSignal.abort(), deps));
  assert.equal(rows.length, 0);
});

const clips = (...files: string[]) =>
  parseAssetPack(
    pack(...files.map((file) => ({ ...ASSET, category: "broll", music: undefined, file }))),
    "curated",
  );

test("US-412 an imported clip gets one frame, and other categories get none", async () => {
  const { deps, rows, log, frames } = world();
  await importAssetPack([...clips("x-1.mp4", "x-2.mp4"), ...entries("y-1.m4a")], signal(), deps);
  assert.deepEqual([...frames.keys()], [rows[0]!.id]);
  assert.deepEqual(
    log.filter((line) => line.startsWith("capture")),
    ["capture /staged/x-1.mp4 4000000"],
  );
});

test("US-412 the next import adds the frame that a registered clip lacks", async () => {
  const { deps, rows, frames } = world();
  await importAssetPack(clips("x-1.mp4"), signal(), deps);
  frames.clear();
  // Another pack calls the same bytes music. The stored category decides.
  const [again] = await importAssetPack(entries("x-2.m4a"), signal(), deps);
  assert.equal(again!.status, "duplicate");
  assert.deepEqual([...frames.keys()], [rows[0]!.id]);
});

test("US-412 a clip without a frame is refused before anything is stored", async () => {
  const { deps, rows, log, frames } = world();
  const [result] = await importAssetPack(clips("dark-1.mp4"), signal(), deps);
  assert.ok(result!.status === "rejected" && result!.code === "decode_validation_failed");
  assert.equal(rows.length + frames.size, 0);
  assert.ok(!log.some((line) => line.startsWith("put")));
});

const svg = (body: string, root = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"${root}>${body}</svg>`;

test("US-411 icons made of plain shapes are accepted", () => {
  assert.deepEqual(
    inspectIcon(
      `${svg('<g fill="#fff">\n<path d="M4 13L9 18"/><circle cx="1" cy="1" r="1"></circle></g>', ' fill="none"')}\n`,
    ),
    { width: 24, height: 16 },
  );
  for (const root of [
    ' width="24" height="16"',
    ' width="9999px" height="800.25px"',
    ' width="1em" height="1em"',
    ' transform="matrix(0.7 0.7 -0.7 0.7 12 1e1)"',
  ])
    assert.deepEqual(inspectIcon(svg("", root)), { width: 24, height: 16 }, root);
  inspectIcon(
    svg(
      '<g transform="translate(0,1280) scale(0.1,-0.1)"><path fill="#1e9999" d="M12800 0.5.5"/></g>',
    ),
  );
});

test("US-411 icons cannot ask a renderer for an absurd size", () => {
  for (const text of [
    svg("", ' width="99999999" height="9e99"'),
    svg("", ' width="10000"'),
    svg("", ' height="9e9"'),
    svg("", ' width="0"'),
    svg("", ' width="1000em"'),
    svg("", ' width=""'),
    svg("", ' transform="scale(1e30)"'),
    svg('<g transform="scale(1e30)"/>'),
    svg('<g transform="scale(-5000)"/>'),
    svg('<g transform="matrix(1 0 0 5000 0 0)"/>'),
    svg('<g transform="skewX(89.9999)"/>'),
    svg('<g transform="scale(100) scale(100)"/>'),
    svg('<g transform="scale(100)"><g transform="scale(100)"/></g>'),
    svg('<g transform="scale(100"/>'),
    svg('<g transform="SCALE(2)"/>'),
    svg('<path d="M0 0L1e30 5"/>'),
    svg('<path stroke-width="999999999" d="M0 0"/>'),
  ])
    assert.throws(
      () => inspectIcon(text),
      (error: unknown) => error instanceof AssetRejected && error.code === "unsafe_icon",
      text,
    );
});

test("US-411 icons with anything else are refused", () => {
  for (const text of [
    "",
    "not an icon",
    svg("<script>alert(1)</script>"),
    svg("<style>path{}</style>"),
    svg('<image href="https://a.example/x.png"/>'),
    svg('<use href="#a"/>'),
    svg('<a xlink:href="javascript:alert(1)"><path d="M0 0"/></a>'),
    svg("<foreignObject/>"),
    svg('<path onload="alert(1)" d="M0 0"/>'),
    svg('<path style="fill:red" d="M0 0"/>'),
    svg('<path fill="url(#a)" d="M0 0"/>'),
    svg('<path fill="URL (https)" d="M0 0"/>'),
    svg('<path d="&#x6a;"/>'),
    svg("<path d='M0 0'/>"),
    svg('<path d="M0 0" d="M1 1"/>'),
    svg("text"),
    svg("<!-- comment -->"),
    svg("<![CDATA[x]]>"),
    svg("<g>"),
    svg("</g>"),
    svg("", ' onload="alert(1)"'),
    svg("<g>".repeat(20) + "</g>".repeat(20)),
    svg("<g/>".repeat(600)),
    `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${svg("")}`,
    `<?xml version="1.0"?>${svg("")}`,
    `${svg("")}<script/>`,
    svg("") + svg(""),
    '<svg viewBox="0 0 24 24"></svg>',
    '<svg xmlns="http://www.w3.org/1999/xhtml" viewBox="0 0 24 24"></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 99999 24"></svg>',
    '<path xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>',
  ])
    assert.throws(
      () => inspectIcon(text),
      (error: unknown) => error instanceof AssetRejected && error.code === "unsafe_icon",
      text,
    );
});

test("US-411 a long hostile icon is refused quickly", () => {
  const started = Date.now();
  assert.throws(() => inspectIcon(`<svg${' a="b"'.repeat(10_000)}!`), AssetRejected);
  assert.throws(() => inspectIcon(`<svg${" ".repeat(60_000)}!`), AssetRejected);
  assert.ok(Date.now() - started < 5_000);
});
