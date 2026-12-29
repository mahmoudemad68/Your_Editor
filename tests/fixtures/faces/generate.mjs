/**
 * Rebuilds the face fixtures from two NASA recordings with the product's own proxy recipe.
 * Needs FFmpeg with libx264, network access and a built `@editagent/media-core`. CI never runs this:
 * the committed files are the test inputs. An encoder version can change the bytes; review the diff.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDerivativePreset } from "../../../packages/media-core/dist/ffmpeg-presets.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const nasa = (id) => ({ id, url: `https://images-assets.nasa.gov/video/${id}/${id}~medium.mp4` });
const TWO = nasa(
  "iss064m260341739_Expedition_64_Astronauts_Rubins_and_Glover_speak_with_National_Science_Foundation_210203",
);
const ONE = nasa("jsc2021m000102_Expedition_65_Vande_Hei_Live_Shots_210323");

/** `crop` and `transpose` make phone footage: sideways pixels and a matrix that turns them upright. */
const FIXTURES = [
  { file: "two-speakers.mp4", source: TWO, start: 122, seconds: 12, faces: 2 },
  { file: "one-speaker.mp4", source: ONE, start: 780, seconds: 8, faces: 1 },
  { file: "phone-90.mp4", source: ONE, start: 780, seconds: 4, faces: 1, rotation: 90 },
  { file: "phone-270.mp4", source: ONE, start: 780, seconds: 4, faces: 1, rotation: 270 },
];
/** A portrait window of the 1280x720 picture, as fractions, with the speaker inside. */
const PORTRAIT = { x: 0.375, y: 0, width: 0.31640625, height: 1 };

const work = mkdtempSync(join(tmpdir(), "face-fixtures-"));
const ffmpeg = (args) => {
  const { status } = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
  if (status !== 0) throw new Error("FFmpeg failed.");
};
const x264 = ["-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "slow", "-crf", "20"];

function source({ source: from, start, seconds, rotation }) {
  const upright = join(work, "upright.mp4");
  const input = ["-ss", String(start), "-t", String(seconds), "-i", from.url];
  if (!rotation) {
    ffmpeg([...input, "-vf", "scale=640:360", ...x264, upright]);
    return upright;
  }
  const { x, y, width, height } = PORTRAIT;
  const crop = `crop=iw*${width}:ih*${height}:iw*${x}:ih*${y},scale=360:640`;
  // FFmpeg's -display_rotation is anticlockwise, the product's `rotation` is clockwise.
  const turn = rotation === 90 ? "transpose=cclock" : "transpose=clock";
  const sideways = join(work, "sideways.mp4");
  ffmpeg([...input, "-vf", `${crop},${turn}`, ...x264, sideways]);
  const phone = join(work, "phone.mp4");
  ffmpeg(["-display_rotation", String(360 - rotation), "-i", sideways, "-c", "copy", phone]);
  return phone;
}

try {
  const fixtures = FIXTURES.map((fixture) => {
    const output = join(here, fixture.file);
    const input = source(fixture);
    ffmpeg(
      buildDerivativePreset(input, output, {
        variant: "proxy",
        parameters: { sourceDurationUs: String(fixture.seconds * 1_000_000) },
      }),
    );
    if (fixture.rotation === 90)
      ffmpeg(["-t", "1", "-i", input, "-c", "copy", join(here, "phone-90-source.mp4")]);
    const { source: from, ...rest } = fixture;
    return { ...rest, nasaId: from.id, sha256: hash(output) };
  });
  fixtures.push({
    file: "phone-90-source.mp4",
    nasaId: ONE.id,
    purpose: "Sideways pixels with a display matrix; the analyzer must refuse it.",
    sha256: hash(join(here, "phone-90-source.mp4")),
  });
  writeFileSync(
    join(here, "manifest.json"),
    `${JSON.stringify({ recipe: "us128-v1", portrait: PORTRAIT, fixtures }, null, 2)}\n`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}

function hash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
