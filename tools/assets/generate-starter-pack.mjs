/**
 * Writes the project-authored starter pack (US-411): synthetic music beds, sound effects, abstract
 * B-roll and icons, all CC0-1.0. It downloads nothing and the output is never committed.
 *
 *   node tools/assets/generate-starter-pack.mjs <new or empty directory>
 *
 * The same FFmpeg build gives the same bytes. Another build can encode different bytes, and those
 * are new assets for the registry.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { BROLL, ICONS, MUSIC, SOUND_EFFECTS } from "./starter-pack.mjs";
import { bedLoop, musicBed, SAMPLE_RATE, soundEffect } from "./synth.mjs";

const RIGHTS = {
  license: {
    kind: "spdx",
    id: "CC0-1.0",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
  },
  source: { name: "project-generated" },
};
const slug = (name) => name.toLowerCase().replaceAll(" ", "-");

function ffmpeg(input, args, output) {
  const result = spawnSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    // Bitexact output keeps the bytes the same on every run.
    // prettier-ignore
    ["-hide_banner", "-v", "error", "-nostdin", "-n", ...args, "-map_metadata", "-1",
     "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", output],
    { input, shell: false, timeout: 120_000, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`FFmpeg failed for ${output}: ${result.stderr}`);
}

export function writeAudio(pcm, output) {
  // prettier-ignore
  ffmpeg(pcm, ["-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0",
    "-c:a", "aac", "-b:a", "160k", "-f", "ipod"], output);
}

export function writeClip(clip, seed, output) {
  const colors = clip.colors.map((color, index) => `c${index}=0x${color}`).join(":");
  // The gradients source is slow, and these smooth pictures survive scaling: draw small.
  const source =
    `gradients=size=${clip.width / 4}x${clip.height / 4}:rate=30:duration=4:nb_colors=${clip.colors.length}` +
    `:${colors}:type=${clip.type}:speed=${clip.speed}:seed=${seed}`;
  // One thread: with two, x264 sometimes gave other bytes for the same frames.
  // prettier-ignore
  ffmpeg(undefined, ["-f", "lavfi", "-i", source, "-an", "-vf", `scale=${clip.width}:${clip.height}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "1", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", "-f", "mp4"], output);
}

function iconSvg(body) {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>\n`
  );
}

/** Returns the manifest that it wrote. A test can pass encoders that write something smaller. */
export function generateStarterPack(
  directory,
  { log = () => {}, encodeAudio = writeAudio, encodeClip = writeClip } = {},
) {
  mkdirSync(directory, { recursive: true });
  if (readdirSync(directory).length > 0) throw new Error("The output directory must be empty.");
  const assets = [];
  const add = (folder, extension, asset, write) => {
    const file = `${folder}/${slug(asset.name)}.${extension}`;
    write(path.resolve(directory, file));
    assets.push({ file, ...asset, ...RIGHTS });
  };
  for (const folder of ["music", "sfx", "broll", "icons"]) mkdirSync(path.join(directory, folder));

  for (const [index, { name, bpm, moods, ...bed }] of MUSIC.entries())
    add(
      "music",
      "m4a",
      {
        category: "music",
        name,
        description: `Synthetic instrumental loop at ${bpm} BPM.`,
        tags: ["instrumental", "loop", bed.drums ? "drums" : "no-drums"],
        music: { bpm, moods, loop: bedLoop({ bpm, ...bed }) },
      },
      (output) => encodeAudio(musicBed({ bpm, seed: 1000 + index, ...bed }), output),
    );
  log(`${MUSIC.length} music beds`);
  for (const [index, { name, tags, sound }] of SOUND_EFFECTS.entries())
    add("sfx", "m4a", { category: "sound_effect", name, tags }, (output) =>
      encodeAudio(soundEffect({ seed: 2000 + index, ...sound }), output),
    );
  log(`${SOUND_EFFECTS.length} sound effects`);
  for (const [index, clip] of BROLL.entries())
    add(
      "broll",
      "mp4",
      {
        category: "broll",
        name: clip.name,
        description: `Abstract ${clip.type} color motion.`,
        tags: clip.tags,
      },
      (output) => encodeClip(clip, 3000 + index, output),
    );
  log(`${BROLL.length} B-roll clips`);
  for (const { name, tags, body } of ICONS)
    add("icons", "svg", { category: "icon", name, tags }, (output) =>
      writeFileSync(output, iconSvg(body), { flag: "wx" }),
    );
  log(`${ICONS.length} icons`);

  const manifest = { schemaVersion: 1, name: "Project starter pack", assets };
  writeFileSync(path.join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    process.stderr.write("usage: generate-starter-pack.mjs <new or empty directory>\n");
    process.exitCode = 1;
  } else {
    generateStarterPack(process.argv[2], { log: (line) => process.stdout.write(`${line}\n`) });
  }
}
