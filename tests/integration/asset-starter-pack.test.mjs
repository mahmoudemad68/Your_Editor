import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createUuidV7, instant } from "../../packages/domain/dist/index.js";
import {
  generateStarterPack,
  writeAudio,
  writeClip,
} from "../../tools/assets/generate-starter-pack.mjs";
import { BROLL, MUSIC, SOUND_EFFECTS } from "../../tools/assets/starter-pack.mjs";
import { bedLoop, musicBed, soundEffect } from "../../tools/assets/synth.mjs";

const worker = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../workers/media-worker",
);
const require = createRequire(path.join(worker, "package.json"));
const { parseAssetPack } = require("./dist/application/asset-pack.js");
const { inspectIcon } = require("./dist/application/icon-svg.js");
const { importAssetPack } = require("./dist/application/import-asset-pack.js");
const { AssetPackDirectory } = require("./dist/infrastructure/asset-pack-directory.js");
const { SandboxedMusicSampler } = require("./dist/infrastructure/music-sampler.js");
const { SandboxedAssetValidator } = require("./dist/infrastructure/asset-file-validator.js");
const { parseValidationPolicy } = require("./dist/application/validation-policy.js");

function temporary(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "us411-pack-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("US-411 the starter pack is licensed, complete and accepted by the importer", (t) => {
  const directory = temporary(t);
  const encoded = [];
  // Encoding all 86 media files takes minutes, so this test writes the raw input instead.
  const manifest = generateStarterPack(directory, {
    encodeAudio: (pcm, output) => {
      encoded.push(pcm.toString("base64"));
      writeFileSync(output, pcm);
    },
    encodeClip: (clip, seed, output) => writeFileSync(output, JSON.stringify([clip, seed])),
  });
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")),
    manifest,
  );
  const entries = parseAssetPack(manifest, "first_party");
  const of = (category) => entries.filter(({ details }) => details.category === category);
  assert.ok(of("music").length >= 15);
  assert.ok(of("music").every(({ details }) => details.music.bpm && details.music.moods.length));
  assert.ok(of("music").every(({ details }) => details.music.loop));
  assert.ok(of("sound_effect").length >= 20);
  assert.ok(of("broll").length >= 50);
  assert.ok(of("icon").length >= 20);
  for (const { details } of entries) {
    assert.equal(details.license.id, "CC0-1.0");
    assert.equal(details.source.name, "project-generated");
  }
  for (const { file } of of("icon"))
    assert.deepEqual(inspectIcon(readFileSync(path.join(directory, file), "utf8")), {
      width: 24,
      height: 24,
    });
  // Equal content would be deduplicated, and the pack would then be smaller than it claims.
  assert.equal(new Set(entries.map(({ file }) => file)).size, entries.length);
  assert.equal(new Set(encoded).size, encoded.length);
  assert.equal(new Set(BROLL.map((clip) => JSON.stringify({ ...clip, name: "" }))).size, 50);
  assert.throws(() => generateStarterPack(directory), /must be empty/);
});

test("US-411 the starter sounds are deterministic", () => {
  const bed = { seed: 1, ...MUSIC[2] };
  assert.ok(musicBed(bed).equals(musicBed(bed)));
  const effect = { seed: 1, ...SOUND_EFFECTS[0].sound };
  assert.ok(soundEffect(effect).equals(soundEffect(effect)));
  assert.ok(!soundEffect(effect).equals(soundEffect({ ...effect, seed: 2 })));
});

test("US-414 the loop of every bed lasts whole bars", () => {
  for (const { bpm, moods: _, ...bed } of MUSIC) {
    const { startUs, endUs } = bedLoop({ bpm, ...bed }),
      bars = (endUs - startUs) / (240e6 / bpm);
    // To the microsecond.
    assert.ok(Math.abs(bars - Math.round(bars)) < 1e-6 && Math.round(bars) >= 4);
  }
});

test("US-414 the import measures the loop of every encoded bed and accepts it", async (t) => {
  const directory = temporary(t),
    policy = parseValidationPolicy({}),
    ffmpeg = process.env.FFMPEG_PATH || "ffmpeg",
    sampler = new SandboxedMusicSampler(policy, ffmpeg),
    manifest = generateStarterPack(directory, {
      encodeClip: (clip, seed, output) => writeFileSync(output, JSON.stringify([clip, seed])),
    }),
    beds = manifest.assets.filter(({ category }) => category === "music"),
    rows = [],
    sampled = [];
  const run = async (assets) =>
    importAssetPack(
      parseAssetPack({ ...manifest, assets }, "first_party"),
      globalThis.AbortSignal.timeout(300_000),
      {
        files: await AssetPackDirectory.open(directory, null),
        validator: new SandboxedAssetValidator(
          policy,
          ffmpeg,
          process.env.FFPROBE_PATH || "ffprobe",
        ),
        objects: { put: async () => undefined },
        assets: { findByContent: async () => null, save: async (asset) => void rows.push(asset) },
        music: {
          sample: (...call) => {
            sampled.push(call[1]);
            return sampler.sample(...call);
          },
        },
        now: () => instant(5n),
        newId: () => createUuidV7(Date.now(), randomBytes(10)),
      },
    );
  const results = await run(beds);
  assert.equal(beds.length, MUSIC.length);
  assert.deepEqual(
    results.filter(({ status }) => status !== "imported"),
    [],
  );
  assert.equal(sampled.length, 2 * MUSIC.length, "both sides of every jump");
  assert.ok(rows.every(({ details }) => details.music.loop));
  // Behind the end of the file nothing is decoded.
  const [first] = globalThis.structuredClone(beds);
  first.music.loop.endUs = 1_800_000_000;
  const [refused] = await run([first]);
  assert.deepEqual([refused.status, refused.code], ["rejected", "invalid_metadata"]);
  assert.equal(sampled.length, 2 * MUSIC.length);
});

test("US-411 encoded starter media passes hostile-file validation", async (t) => {
  const directory = temporary(t);
  const validator = new SandboxedAssetValidator(
    parseValidationPolicy({}),
    process.env.FFMPEG_PATH || "ffmpeg",
    process.env.FFPROBE_PATH || "ffprobe",
  );
  const check = (category, file) =>
    validator.validate(category, file, globalThis.AbortSignal.timeout(60_000));
  const effects = ["Tick", "Riser"].map((name) => SOUND_EFFECTS.find((e) => e.name === name));
  for (const [index, { sound }] of effects.entries()) {
    const file = path.join(directory, `${index}.m4a`);
    writeAudio(soundEffect({ seed: 1, ...sound }), file);
    const { technical } = await check("sound_effect", file);
    assert.equal(technical.mimeType, "audio/mp4");
    assert.ok(technical.durationUs > 0n);
  }
  const file = path.join(directory, "clip.mp4");
  const clip = BROLL.at(-1);
  writeClip(clip, 1, file);
  const { technical } = await check("broll", file);
  assert.deepEqual([technical.width, technical.height], [clip.width, clip.height]);
  assert.equal(technical.durationUs, 4_000_000n);
  const again = path.join(directory, "again.mp4");
  writeClip(clip, 1, again);
  assert.ok(readFileSync(again).equals(readFileSync(file)), "encoding is repeatable");
});
