/** US-314: real speech and synthetic music, and a sound check of the renders that mix them. The
 * voice is on the left channel and the music on the right, so a finished file shows both levels. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";

const RATE = 48000;
/** What our Silero detector finds in the first `seconds` of these recordings with its default
 * settings, in milliseconds. Both recordings are near -40 LUFS, far below any platform target. */
const VOICES = [
  {
    file: "ar.wav",
    seconds: 8,
    speech: [
      [1052, 4772],
      [4924, 6148],
      [6300, 7172],
      [7228, 8000],
    ],
  },
  {
    file: "en.wav",
    seconds: 4,
    speech: [
      [0, 1764],
      [2300, 4000],
    ],
  },
];
export const MUSIC_SECONDS = 3;

/** Writes the sources. `at` is where a voice starts when all of them play one after the other. */
export function createMixSources(directory) {
  const create = (file, input, seconds, pan) => {
    execFileSync("ffmpeg", [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${seconds}`],
      ...[...input, "-t", String(seconds), "-map", "0:v", "-map", "1:a"],
      ...["-af", `aresample=${RATE},pan=stereo|${pan}`, "-c:a", "aac", "-b:a", "192k"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-threads", "1", file],
    ]);
    return file;
  };
  let at = 0;
  const voices = VOICES.map(({ file, seconds, speech }) => {
    const voice = {
      at,
      seconds,
      speech,
      file: create(
        `${directory}/mix-${file}.mp4`,
        ["-i", fileURLToPath(new URL(`../../tests/fixtures/asr/${file}`, import.meta.url))],
        seconds,
        "c0=c0|c1=0*c0",
      ),
    };
    at += seconds;
    return voice;
  });
  // A steady chord over a beat: the peaks and the level of ordinary music.
  const music = "0.2*(sin(2*PI*220*t)+sin(2*PI*554*t))+0.4*sin(2*PI*90*t)*exp(-12*mod(t,0.5))";
  return {
    voices,
    music: create(
      `${directory}/mix-music.mp4`,
      ["-f", "lavfi", "-i", `aevalsrc='${music}':s=${RATE}`],
      MUSIC_SECONDS,
      "c0=0*c0|c1=c0",
    ),
  };
}
/** Loudness and true peak by EBU R128, and how far the music is below the voice in each region. */
export function measureMix(file, voices) {
  const { stderr, status } = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  assert.equal(status, 0);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:")),
    read = (name, unit) =>
      Number(new RegExp(`\\b${name}:\\s+(-?[0-9.]+|-inf) ${unit}\\b`).exec(summary)?.[1]);
  const bytes = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", file, "-f", "f32le", "-ac", "2", "-ar", String(RATE), "pipe:1"],
      { maxBuffer: 256 * 1024 * 1024 },
    ),
    samples = new Float32Array(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    );
  const levelDb = (channel, fromMs, toMs) => {
    let sum = 0,
      count = 0;
    for (let i = fromMs * 48; i < toMs * 48 && i * 2 + 1 < samples.length; i++, count++)
      sum += samples[i * 2 + channel] ** 2;
    return 10 * Math.log10(Math.max(sum / count, 1e-12));
  };
  const regions = voices.flatMap(({ at, speech }) =>
    speech.map(([from, to]) => [at * 1000 + from, at * 1000 + to]),
  );
  return {
    integratedLufs: read("I", "LUFS"),
    truePeakDbtp: read("Peak", "dBFS"),
    musicBelowSpeechDb: regions.map(([a, b]) => levelDb(0, a, b) - levelDb(1, a, b)),
    // The first recording starts with a pause: here the music plays at its own level.
    musicBeforeSpeechDb: levelDb(1, 300, 800),
    musicUnderSpeechDb: levelDb(1, ...regions[0]),
  };
}
/** AC1 and AC2 of US-314, on the published file. */
export function verifyMix(file, { voices, loudness, separationDb, music }) {
  const sound = measureMix(file, voices),
    text = JSON.stringify(sound);
  assert.ok(
    Math.abs(sound.integratedLufs - loudness.integratedLufs) <= loudness.toleranceLu,
    `Integrated loudness: ${text}`,
  );
  assert.ok(sound.truePeakDbtp < loudness.maxTruePeakDbtp, `True peak: ${text}`);
  if (!music) return sound;
  const closest = Math.min(...sound.musicBelowSpeechDb);
  if (separationDb === null)
    // The control: without ducking the same music is too loud, and this check notices.
    assert.ok(closest < 12, `Music without ducking: ${text}`);
  else {
    assert.ok(closest >= separationDb, `Music below speech: ${text}`);
    assert.ok(sound.musicBeforeSpeechDb - sound.musicUnderSpeechDb >= 6, `Ducking: ${text}`);
  }
  return sound;
}
