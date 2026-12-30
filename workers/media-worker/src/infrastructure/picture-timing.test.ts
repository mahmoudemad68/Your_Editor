/**
 * Runs the real proxy and ASR presets on files whose picture and sound start at different times,
 * and compares the content of the two results: a flash in the picture and a tone in the sound.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createUuidV7,
  instant,
  MediaAsset,
  mediaAssetId,
  projectId,
  type ProbeResult,
} from "@editagent/domain";
import { buildDerivativePreset } from "@editagent/media-core";
import { derivativePlans, DERIVATION_VERSION } from "../application/derivative-plan.js";
import { validateMediaAsset, type MediaValidator } from "../application/validate-media.js";
import { parseValidationPolicy } from "../application/validation-policy.js";
import { SandboxedMediaValidator } from "./media-validator.js";

const ffmpeg = process.env["FFMPEG_PATH"] ?? "ffmpeg",
  ffprobe = process.env["FFPROBE_PATH"] ?? "ffprobe";
const id = () => createUuidV7(Date.now(), randomBytes(10));
const signal = () => new AbortController().signal;
const FRAME = 1 / 30;

function run(executable: string, args: readonly string[]): Buffer {
  const result = spawnSync(executable, args, { timeout: 60_000, maxBuffer: 64_000_000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

/**
 * A white flash `flash` seconds into the picture and a tone `tone` seconds into the sound. Each
 * track is then moved on the container's timeline.
 */
function encode(
  file: string,
  move: { picture: number; sound: number },
  at: { flash: number; tone: number },
): void {
  run(ffmpeg, [
    ..."-v error -y -itsoffset".split(" "),
    String(move.picture),
    ..."-f lavfi -i".split(" "),
    `color=black:s=320x180:r=30:d=4,drawbox=c=white:t=fill:enable='between(t,${at.flash - 0.001},${at.flash + 0.2})'`,
    "-itsoffset",
    String(move.sound),
    ..."-f lavfi -i".split(" "),
    `aevalsrc='if(between(t,${at.tone},${at.tone + 0.2}),0.6*sin(2*PI*1000*t),0)':s=48000:d=4`,
    ..."-map 0:v -map 1:a -fps_mode passthrough -c:v libx264 -bf 2 -pix_fmt yuv420p -c:a pcm_s16le -avoid_negative_ts disabled".split(
      " ",
    ),
    file,
  ]);
}

function flashIn(proxy: string): number {
  const grey = run(ffmpeg, [
    ..."-v error -i".split(" "),
    proxy,
    ..."-vf scale=1:1 -pix_fmt gray -f rawvideo -".split(" "),
  ]);
  return grey.findIndex((value) => value > 128) * FRAME;
}

function toneIn(wav: Buffer): number {
  let at = 12;
  while (wav.toString("latin1", at, at + 4) !== "data") at += 8 + wav.readUInt32LE(at + 4);
  for (let i = at + 8; i + 1 < wav.length; i += 2)
    if (Math.abs(wav.readInt16LE(i)) > 2000) return (i - at - 8) / 2 / 16_000;
  return -1;
}

async function uploaded(file: string): Promise<MediaAsset> {
  const bytes = await readFile(file);
  return MediaAsset.createUploaded({
    id: mediaAssetId(id()),
    projectId: projectId(id()),
    createdAt: instant(1n),
    displayFilename: "take.mp4",
    mimeType: "video/mp4",
    byteSize: bytes.length,
    contentSha256: createHash("sha256").update(bytes).digest("hex"),
  });
}

/** The worker's own inspection, on a repository in memory. */
async function inspect(asset: MediaAsset, file: string, validator: MediaValidator, at = 2n) {
  let saved = asset;
  await validateMediaAsset(asset.id, signal(), {
    media: {
      loadForInspection: async () => ({ asset, revision: "1" }),
      saveInspection: async (value: MediaAsset) => {
        // What the JSONB column keeps.
        saved = MediaAsset.restore({
          ...value.toSnapshot(),
          streams: JSON.parse(JSON.stringify(value.streams)),
        });
      },
    } as never,
    staging: {
      stage: async () => ({
        filePath: file,
        contentSha256: asset.contentSha256!,
        release: async () => undefined,
      }),
    } as never,
    validator,
    now: () => instant(at),
  });
  return saved;
}

const validator = new SandboxedMediaValidator(parseValidationPolicy({}), ffmpeg, ffprobe);

test("the recorded origin pairs the picture and the sound of the real presets", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "editagent-picture-"));
  try {
    for (const { name, file, move, at, origin } of [
      {
        name: "matched zero",
        file: "zero.mov",
        move: { picture: 0, sound: 0 },
        at: { flash: 1, tone: 1 },
        origin: 0,
      },
      {
        name: "picture 500 ms late",
        file: "offset.mov",
        move: { picture: 0.5, sound: 0 },
        at: { flash: 1, tone: 1.5 },
        origin: 0.5,
      },
      {
        name: "picture 500 ms late in Matroska",
        file: "offset.mkv",
        move: { picture: 0.5, sound: 0 },
        at: { flash: 1, tone: 1.5 },
        origin: 0.5,
      },
      {
        name: "late audio",
        file: "late.mov",
        move: { picture: 0, sound: 0.7 },
        at: { flash: 1.5, tone: 0.8 },
        origin: 0,
      },
      {
        name: "common start at 2 s",
        file: "common.mkv",
        move: { picture: 2, sound: 2 },
        at: { flash: 1, tone: 1 },
        origin: 0,
      },
      {
        name: "common start at 2 s, picture 300 ms later still",
        file: "both.mkv",
        move: { picture: 2.3, sound: 2 },
        at: { flash: 1, tone: 1.3 },
        origin: 0.3,
      },
    ])
      await t.test(name, async () => {
        const input = path.join(directory, file);
        encode(input, move, at);
        const asset = await inspect(await uploaded(input), input, validator);
        assert.equal(asset.validation.status, "validated");
        const evidence = asset.pictureTiming;
        assert.ok(evidence);
        assert.equal(evidence.sourceSha256, asset.contentSha256);
        assert.equal(evidence.derivation, DERIVATION_VERSION);
        const originUs = Number(evidence.originUs);
        assert.ok(Math.abs(originUs - origin * 1e6) <= 1000, evidence.originUs);
        assert.ok(Math.abs(Number(evidence.endUs) - originUs - 4e6) <= 1000, evidence.endUs);

        const plans = derivativePlans(asset);
        const outputs = ["proxy", "asr"].map((variant) => {
          const plan = plans.find((entry) => entry.variant === variant)!;
          assert.equal(plan.parameters["version"], evidence.derivation);
          const output = path.join(directory, `${file}.${variant}`);
          run(ffmpeg, buildDerivativePreset(input, output, plan));
          return output;
        });
        const flash = flashIn(outputs[0]!),
          tone = toneIn(await readFile(outputs[1]!));
        assert.ok(flash > 0 && tone > 0);
        assert.ok(
          Math.abs(flash + originUs / 1e6 - tone) <= FRAME,
          `flash ${flash} + ${originUs / 1e6} is not at tone ${tone}`,
        );
        // The times of the two files differ by that origin, so equal clocks would be wrong.
        if (origin > 0) assert.ok(Math.abs(flash - tone) > origin - FRAME);
      });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a file that proves no time stays valid, without the evidence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "editagent-picture-"));
  try {
    const input = path.join(directory, "zero.mov");
    encode(input, { picture: 0, sound: 0 }, { flash: 1, tone: 1 });
    const asset = await uploaded(input);

    const unsure = Object.create(validator, {
      measurePicture: { value: async () => null },
    }) as MediaValidator;
    const inspected = await inspect(asset, input, unsure);
    assert.equal(inspected.validation.status, "validated");
    assert.equal(inspected.pictureTiming, null);
    assert.equal("pictureTiming" in inspected.streams![0]!, false);

    // The first picture is unreadable: only the measurement fails.
    const list = JSON.parse(
      run(ffprobe, [
        ..."-v error -select_streams v:0 -show_entries packet=pos,size -of json".split(" "),
        input,
      ]).toString(),
    ) as { packets: { pos: string; size: string }[] };
    const broken = await readFile(input);
    const { pos, size } = list.packets[0]!;
    broken.fill(0xff, Number(pos), Number(pos) + Number(size));
    const damaged = path.join(directory, "damaged.mov");
    await writeFile(damaged, broken);
    assert.equal(await validator.measurePicture(damaged, signal()), null);

    const cancelled = new AbortController();
    cancelled.abort(new Error("stop"));
    await assert.rejects(validator.measurePicture(input, cancelled.signal), /stop/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a new inspection proves an older asset, and other bytes void the proof", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "editagent-picture-"));
  try {
    const input = path.join(directory, "offset.mov");
    encode(input, { picture: 0.5, sound: 0 }, { flash: 1, tone: 1.5 });
    const asset = await uploaded(input);
    const probe: ProbeResult = await validator.validate(input, signal());
    const historical = asset
      .recordInspection(probe, instant(2n))
      .recordValidation(validator.policySignature, null, instant(2n));
    assert.equal(historical.pictureTiming, null);

    const proven = await inspect(historical, input, validator, 3n);
    assert.equal(proven.pictureTiming?.originUs, "500000");
    // The derivatives stay as they are: their signatures and keys do not depend on the proof.
    assert.deepEqual(derivativePlans(proven), derivativePlans(historical));

    const streams = proven.streams!.map((stream) =>
      stream.pictureTiming === undefined
        ? stream
        : {
            ...stream,
            pictureTiming: { ...stream.pictureTiming, sourceSha256: "0".repeat(64) },
          },
    );
    assert.equal(MediaAsset.restore({ ...proven.toSnapshot(), streams }).pictureTiming, null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
