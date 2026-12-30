import assert from "node:assert/strict";
import { test } from "node:test";
import { readPictureTiming } from "./index.js";

const packets = (lines: readonly string[], base = "1/1000", start = "0.000000") =>
  [
    ...lines,
    `format|start_time=${start}`,
    ...(base === "" ? [] : [`stream|time_base=${base}`]),
    "",
  ].join("\n");
const packet = (pts: number | string, duration: number | string = 40, flags = "___") =>
  `packet|pts=${pts}|duration=${duration}|flags=${flags}`;

test("the decoder and the container have to agree on the first picture", () => {
  // Decoding order differs from presentation order.
  const list = packets([packet(500, 40, "K__"), packet(620), packet(540), packet(580)]);
  assert.deepEqual(readPictureTiming("500 1/1000\n", list), {
    originUs: 500_000n,
    endUs: 660_000n,
  });
  assert.equal(readPictureTiming("540 1/1000\n", list), null);
  assert.equal(readPictureTiming("0 1/1000\n", list), null);
});

test("the start time of the container is taken off, as FFmpeg does", () => {
  const list = packets([packet(2500, 40, "K__"), packet(2540)], "1/1000", "2.000000");
  assert.deepEqual(readPictureTiming("500 1/1000", list), { originUs: 500_000n, endUs: 580_000n });
  // Without that, the raw time would pass for the origin.
  assert.equal(readPictureTiming("2500 1/1000", list), null);
});

test("fractional time bases are exact, and frames that an edit list drops do not count", () => {
  const list = packets(
    [packet(0, 1001, "KD_"), packet(1001, 1001, "K__"), packet(2002, 1001)],
    "1/30000",
  );
  assert.deepEqual(readPictureTiming("1001 1/30000", list), {
    originUs: 33_367n,
    endUs: 100_100n,
  });
});

test("a last frame that is shorter than the proxy's still fills one proxy frame", () => {
  const list = packets([packet(0, 8, "K__"), packet(8, "N/A")]);
  assert.deepEqual(readPictureTiming("0 1/1000", list), { originUs: 0n, endUs: 41_333n });
});

test("uncertain times prove nothing", () => {
  const fine = [packet(0, 40, "K__"), packet(40)];
  assert.notEqual(readPictureTiming("0 1/1000", packets(fine)), null);
  for (const [frame, list] of [
    ["", packets(fine)],
    ["N/A 1/1000", packets(fine)],
    ["-40 1/1000", packets([packet(-40), packet(0)])],
    ["0 0/1000", packets(fine)],
    ["0 1/0", packets(fine)],
    ["0 1/1000\n40 1/1000", packets(fine)],
    ["0 1/1000", ""],
    ["0 1/1000", packets([])],
    ["0 1/1000", packets([...fine, packet("N/A")])],
    ["0 1/1000", packets([...fine, packet(80, -1)])],
    ["0 1/1000", packets(fine, "")],
    ["0 1/1000", packets(fine, "1/0")],
    ["0 1/1000", packets(fine, "1/1000", "N/A")],
    ["0 1/1000", packets(Array.from({ length: 108_001 }, (_, i) => packet(i)))],
  ] as const)
    assert.equal(readPictureTiming(frame, list), null);
});
