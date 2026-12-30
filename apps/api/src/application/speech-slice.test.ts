import assert from "node:assert/strict";
import { test } from "node:test";
import { pcmData, pcmWav, readSpeechSlice, sampleAt, speechSamples } from "./speech-slice.js";

function wav(
  chunks: readonly (readonly [id: string, body: Buffer])[],
  { riff = "RIFF", form = "WAVE", size }: { riff?: string; form?: string; size?: number } = {},
): Buffer {
  const parts = chunks.flatMap(([id, body]) => {
    const head = Buffer.alloc(8);
    head.write(id, 0, "latin1");
    head.writeUInt32LE(body.length, 4);
    return [head, body, Buffer.alloc(body.length % 2)];
  });
  const body = Buffer.concat(parts),
    head = Buffer.alloc(12);
  head.write(riff, 0, "latin1");
  head.writeUInt32LE(size ?? body.length + 4, 4);
  head.write(form, 8, "latin1");
  return Buffer.concat([head, body]);
}
function format(change: Partial<Record<"tag" | "channels" | "rate" | "bits", number>> = {}) {
  const { tag = 1, channels = 1, rate = 16_000, bits = 16 } = change;
  const body = Buffer.alloc(16);
  body.writeUInt16LE(tag, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(rate, 4);
  body.writeUInt32LE((rate * channels * bits) / 8, 8);
  body.writeUInt16LE((channels * bits) / 8, 12);
  body.writeUInt16LE(bits, 14);
  return body;
}
const samples = Buffer.alloc(200, 1);

test("a time takes the first sample that is not before it", () => {
  for (const [us, sample] of [
    [0n, 0],
    [1n, 1],
    [62n, 1],
    [63n, 2],
    [125n, 2],
    [301_500_000n, 4_824_000],
    // 29.97 fps: frame 9045 is at 301.8015 s exactly.
    [301_801_500n, 4_828_824],
    [1_799_999_999n, 28_800_000],
  ] as const)
    assert.equal(sampleAt(us), sample, String(us));
});

test("the samples are found behind chunks of any size, never at a fixed offset", () => {
  assert.deepEqual(
    pcmData(
      wav([
        ["fmt ", format()],
        ["data", samples],
      ]),
      244,
    ),
    {
      start: 44,
      samples: 100,
    },
  );
  // An odd chunk is followed by a padding byte.
  const padded = wav([
    ["LIST", Buffer.alloc(7)],
    ["fmt ", format()],
    ["data", samples],
    ["LIST", Buffer.alloc(4)],
  ]);
  assert.deepEqual(pcmData(padded, padded.length), { start: 60, samples: 100 });
  // Only the start of the file is needed.
  assert.deepEqual(pcmData(padded.subarray(0, 60), padded.length), { start: 60, samples: 100 });
  assert.deepEqual(pcmData(pcmWav(samples), 244), { start: 44, samples: 100 });
});

test("a file that is not complete mono 16-bit 16 kHz PCM is refused", () => {
  const data = ["data", samples] as const,
    good = wav([["fmt ", format()], data]);
  assert.notEqual(pcmData(good, good.length), null);
  for (const [name, file, bytes] of [
    ["empty", Buffer.alloc(0)],
    ["64-bit", wav([["fmt ", format()], data], { riff: "RF64" })],
    ["another form", wav([["fmt ", format()], data], { form: "AVI " })],
    ["truncated object", good, good.length - 2],
    ["longer object", good, good.length + 2],
    ["unfinished size", wav([["fmt ", format()], data], { size: 0xffffffff })],
    ["no format", wav([data])],
    ["format after the samples", wav([data, ["fmt ", format()]])],
    ["two formats", wav([["fmt ", format()], ["fmt ", format()], data])],
    ["short format", wav([["fmt ", format().subarray(0, 14)], data])],
    ["float", wav([["fmt ", format({ tag: 3 })], data])],
    ["extensible", wav([["fmt ", format({ tag: 0xfffe })], data])],
    ["stereo", wav([["fmt ", format({ channels: 2 })], data])],
    ["48 kHz", wav([["fmt ", format({ rate: 48_000 })], data])],
    ["8 bits", wav([["fmt ", format({ bits: 8 })], data])],
    ["no samples", wav([["fmt ", format()]])],
    [
      "empty samples",
      wav([
        ["fmt ", format()],
        ["data", Buffer.alloc(0)],
      ]),
    ],
    [
      "half a sample",
      wav([
        ["fmt ", format()],
        ["data", Buffer.alloc(3)],
      ]),
    ],
  ] as const)
    assert.equal(pcmData(file, bytes ?? file.length), null, name);
  const far = wav([["LIST", Buffer.alloc(5000)], ["fmt ", format()], data]);
  assert.equal(pcmData(far.subarray(0, 4096), far.length), null);
  // A size that points past the end of the object.
  const lying = Buffer.from(good);
  lying.writeUInt32LE(samples.length + 2, 40);
  assert.equal(pcmData(lying, lying.length), null);
});

test("a range that the file does not hold in full is refused, but for the last rounded sample", () => {
  const data = { start: 44, samples: 48_693 };
  // 3.043333 s are 48693.33 samples: the preset wrote 48693.
  assert.deepEqual(speechSamples({ startUs: 3_000_000n, endUs: 3_043_333n }, data, 3_043_333n), {
    first: 48_000,
    end: 48_693,
  });
  assert.equal(speechSamples({ startUs: 3_000_000n, endUs: 3_043_333n }, data, 4_000_000n), null);
  const short = { ...data, samples: 48_692 };
  assert.equal(speechSamples({ startUs: 3_000_000n, endUs: 3_043_333n }, short, 3_043_333n), null);
  // Shorter than one sample.
  assert.equal(speechSamples({ startUs: 1n, endUs: 62n }, data, 3_043_333n), null);
});

test("no sample is asked for before the file is known to hold it", async () => {
  const file = wav([
    ["fmt ", format()],
    ["data", Buffer.alloc(32_000)],
  ]);
  const asked: string[] = [];
  const read = (body: Buffer | null, startUs: bigint, endUs: bigint, byteSize = file.length) => {
    asked.length = 0;
    return readSpeechSlice(
      {
        readRange: async ({ start, end }) => {
          asked.push(`${start}-${end}`);
          return body && body.subarray(start, end);
        },
      },
      { key: "speech", byteSize, sourceDurationUs: 1_000_000n },
      { startUs, endUs },
      new AbortController().signal,
    );
  };
  assert.equal((await read(file, 500_000n, 1_000_000n))?.byteLength, 44 + 16_000);
  assert.deepEqual(asked, ["0-4096", "16044-32044"]);
  assert.equal(await read(file, 500_000n, 2_000_000n), null);
  assert.deepEqual(asked, ["0-4096"]);
  assert.equal(await read(Buffer.alloc(file.length), 0n, 500_000n), null);
  assert.deepEqual(asked, ["0-4096"]);
  assert.equal(await read(null, 0n, 500_000n), null);
  assert.equal(await read(file, 0n, 500_000n, 44), null);
  assert.deepEqual(asked, []);
});
