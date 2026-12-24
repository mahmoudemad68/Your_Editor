import assert from "node:assert/strict";
import { test } from "node:test";
import { meter } from "./metering.js";

const section = (id: number, ...body: number[]) => [id, body.length, ...body];
const body = (...code: number[]) => [code.length + 2, 0, ...code, 0x0b];
const name = (text: string, index: number) => [text.length, ...Buffer.from(text), 0, index];

/** Exports `repeat(times)`, `fill(to, value, bytes)` and `copy(to, from, bytes)`. */
const example = (repeat: readonly number[], imports: readonly number[] = []) =>
  Uint8Array.from([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, 2, 0x60, 1, 0x7f, 0, 0x60, 3, 0x7f, 0x7f, 0x7f, 0),
    ...imports,
    ...section(3, 3, 0, 1, 1),
    ...section(5, 1, 0, 1),
    ...section(6, 1, 0x7f, 1, 0x41, 0, 0x0b),
    ...section(7, 3, ...name("repeat", 0), ...name("fill", 1), ...name("copy", 2)),
    ...section(
      10,
      3,
      ...body(...repeat),
      ...body(0x20, 0, 0x20, 1, 0x20, 2, 0xfc, 11, 0),
      ...body(0x20, 0, 0x20, 1, 0x20, 2, 0xfc, 10, 0, 0),
    ),
  ]);
/** loop: times = times - 1, again unless it is zero. */
const COUNTDOWN = [0x03, 0x40, 0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b];

test("a metered module counts calls, loop iterations and copied bytes, and then stops", async () => {
  const { instance } = await WebAssembly.instantiate(meter(example(COUNTDOWN)));
  const { fuel, ...run } = instance.exports as unknown as {
    fuel: WebAssembly.Global<"i32">;
    repeat(times: number): void;
    fill(to: number, value: number, bytes: number): void;
    copy(to: number, from: number, bytes: number): void;
  };
  const used = (call: () => void) => {
    fuel.value = 1_000_000;
    call();
    return 1_000_000 - fuel.value;
  };
  assert.equal(
    used(() => run.repeat(1)),
    2,
  );
  assert.equal(
    used(() => run.repeat(5000)),
    5001,
  );
  // One for the call and one for each 64 bytes.
  assert.equal(
    used(() => run.fill(0, 7, 6400)),
    101,
  );
  assert.equal(
    used(() => run.copy(6400, 0, 6400)),
    101,
  );

  fuel.value = 5001;
  run.repeat(5000);
  fuel.value = 5000;
  assert.throws(() => run.repeat(5000), WebAssembly.RuntimeError);
  assert.ok(fuel.value < 0);
  fuel.value = 100;
  assert.throws(() => run.fill(0, 7, 6400), WebAssembly.RuntimeError);
});

test("a module that the counter does not fully understand is not metered", () => {
  // A vector instruction, a table copy, and an imported function.
  for (const bytes of [
    example([0xfd, 0, 0, 0]),
    example([0xfc, 14, 0, 0]),
    example(COUNTDOWN, section(2, 1, 1, 0x61, 1, 0x62, 0, 0)),
    example(COUNTDOWN).slice(0, -4),
  ])
    assert.throws(() => meter(bytes), /cannot be metered/);
});
