/**
 * Adds a work counter to a WebAssembly module. A thread cannot interrupt the WebAssembly that it
 * runs, and a small font can make a parser read shared data billions of times. The rewritten module
 * takes one from its exported `fuel` global at each function entry and loop iteration, and one for
 * every 64 bytes of a bulk copy or fill. It traps when the global falls below zero. Nothing else in
 * WebAssembly repeats work, so this bounds the time of any input, and the count is the same on
 * every machine.
 *
 * It knows the instructions that the pinned HarfBuzz build uses and throws for any other. The
 * engine still validates the result when it compiles it.
 */
export function meter(module: Uint8Array): Uint8Array<ArrayBuffer> {
  const sections = readSections(module);
  const body = (id: number) => sections.find((section) => section.id === id)?.body ?? unsupported();
  // Imported functions and globals would come before the module's own in the index space.
  if (sections.some(({ id }) => id === IMPORTS)) unsupported();
  const functions = new Reader(body(FUNCTIONS)).unsigned();
  const fuel = new Reader(body(GLOBALS)).unsigned();
  const helper = unsigned(bulkType(body(TYPES)));

  /** Takes what the instructions in `amount` push, and traps when that much was not left. */
  const spend = (...amount: number[]) => [
    ...[GLOBAL_GET, ...unsigned(fuel), ...amount, I32_SUB, GLOBAL_SET, ...unsigned(fuel)],
    ...[GLOBAL_GET, ...unsigned(fuel), I32_CONST, 0, I32_LT_S, IF, EMPTY, UNREACHABLE, END],
  ];
  /** A function that pays for a bulk instruction, whose last operand is its size, and runs it. */
  const bulk = (...instruction: number[]) => [
    ...[0, ...spend(LOCAL_GET, 2, I32_CONST, 6, I32_SHR_U)],
    ...[LOCAL_GET, 0, LOCAL_GET, 1, LOCAL_GET, 2, ...instruction, END],
  ];
  const inserted = {
    charge: Uint8Array.from(spend(I32_CONST, 1)),
    copy: Uint8Array.of(CALL, ...unsigned(functions)),
    fill: Uint8Array.of(CALL, ...unsigned(functions + 1)),
  };

  const code = new Reader(body(CODE));
  const bodies = Array.from({ length: code.unsigned() }, () =>
    sized(meterFunction(code.take(code.unsigned()), inserted)),
  );
  bodies.push(
    sized([Uint8Array.from(bulk(BULK, MEMORY_COPY, 0, 0))]),
    sized([Uint8Array.from(bulk(BULK, MEMORY_FILL, 0))]),
  );
  const replaced = new Map<number, Uint8Array>([
    [FUNCTIONS, append(body(FUNCTIONS), 2, [...helper, ...helper])],
    [GLOBALS, append(body(GLOBALS), 1, [I32, MUTABLE, I32_CONST, 0, END])],
    [
      EXPORTS,
      append(body(EXPORTS), 1, [4, ...Buffer.from("fuel"), EXPORTED_GLOBAL, ...unsigned(fuel)]),
    ],
    [CODE, Buffer.concat([Uint8Array.from(unsigned(bodies.length)), ...bodies])],
  ]);
  return Uint8Array.from(
    Buffer.concat([
      module.subarray(0, HEADER_BYTES),
      ...sections.flatMap(({ id, body }) => [Uint8Array.of(id), sized([replaced.get(id) ?? body])]),
    ]),
  );
}

const HEADER_BYTES = 8;
const [TYPES, IMPORTS, FUNCTIONS, GLOBALS, EXPORTS, CODE] = [1, 2, 3, 6, 7, 10];
const [FUNCTION_TYPE, I32, EMPTY, MUTABLE, EXPORTED_GLOBAL] = [0x60, 0x7f, 0x40, 1, 3];
const [UNREACHABLE, LOOP, IF, END, CALL] = [0x00, 0x03, 0x04, 0x0b, 0x10];
const [LOCAL_GET, GLOBAL_GET, GLOBAL_SET] = [0x20, 0x23, 0x24];
const [I32_CONST, I32_LT_S, I32_SUB, I32_SHR_U] = [0x41, 0x48, 0x6b, 0x76];
const [BULK, MEMORY_COPY, MEMORY_FILL] = [0xfc, 10, 11];

/** The same function with a charge at its start and at the start of each loop iteration. */
function meterFunction(
  body: Uint8Array,
  { charge, copy, fill }: Record<"charge" | "copy" | "fill", Uint8Array>,
): Uint8Array[] {
  const reader = new Reader(body);
  const parts: Uint8Array[] = [];
  let done = 0;
  /** Puts `bytes` in place of the bytes from `start` to the reader. */
  const replace = (start: number, bytes: Uint8Array) => {
    parts.push(body.subarray(done, start), bytes);
    done = reader.at;
  };
  for (let locals = reader.unsigned(); locals > 0; locals--) {
    reader.unsigned();
    reader.byte();
  }
  replace(reader.at, charge);
  while (reader.at < body.length) {
    const start = reader.at;
    const operation = reader.byte();
    if (operation === LOOP) {
      reader.unsigned();
      replace(reader.at, charge);
    } else if (operation === BULK) {
      const kind = reader.unsigned();
      if (kind === MEMORY_COPY) {
        reader.take(2);
        replace(start, copy);
      } else if (kind === MEMORY_FILL) {
        reader.take(1);
        replace(start, fill);
      } else if (kind > 7) unsupported(); // Up to 7: number conversions without an immediate.
    } else skipImmediates(reader, operation);
  }
  parts.push(body.subarray(done));
  return parts;
}

function skipImmediates(reader: Reader, operation: number): void {
  if (operation >= 0x45 && operation <= 0xc4) return; // Arithmetic and comparisons.
  if (operation >= 0x28 && operation <= 0x3e) {
    // A load or store: alignment and offset. A larger alignment names a second memory.
    if (reader.unsigned() >= 64) unsupported();
    reader.unsigned();
    return;
  }
  switch (operation) {
    case UNREACHABLE:
    case 0x01: // nop
    case 0x05: // else
    case END:
    case 0x0f: // return
    case 0x1a: // drop
    case 0x1b: // select
      return;
    case 0x02: // block
    case IF:
    case 0x0c: // br
    case 0x0d: // br_if
    case CALL:
    case LOCAL_GET:
    case 0x21: // local.set
    case 0x22: // local.tee
    case GLOBAL_GET:
    case GLOBAL_SET:
    case 0x3f: // memory.size
    case 0x40: // memory.grow
    case I32_CONST:
    case 0x42: // i64.const
      // Block types and constants are signed, which does not change their length.
      reader.unsigned();
      return;
    case 0x0e: // br_table
      for (let targets = reader.unsigned(); targets >= 0; targets--) reader.unsigned();
      return;
    case 0x11: // call_indirect
      reader.unsigned();
      reader.unsigned();
      return;
    case 0x43: // f32.const
      reader.take(4);
      return;
    case 0x44: // f64.const
      reader.take(8);
      return;
    default:
      unsupported();
  }
}

interface Section {
  readonly id: number;
  readonly body: Uint8Array;
}

function readSections(module: Uint8Array): Section[] {
  const reader = new Reader(module, HEADER_BYTES);
  const sections: Section[] = [];
  while (reader.at < module.length)
    sections.push({ id: reader.byte(), body: reader.take(reader.unsigned()) });
  return sections;
}

/** The index of the type `(i32, i32, i32) -> ()`. */
function bulkType(types: Uint8Array): number {
  const reader = new Reader(types);
  const count = reader.unsigned();
  for (let index = 0; index < count; index++) {
    if (reader.byte() !== FUNCTION_TYPE) unsupported();
    const parameters = reader.take(reader.unsigned());
    const results = reader.take(reader.unsigned());
    if (parameters.length === 3 && parameters.every((type) => type === I32) && !results.length)
      return index;
  }
  return unsupported();
}

/** A section that starts with a count, with `added` more entries. */
function append(body: Uint8Array, added: number, entries: readonly number[]): Uint8Array {
  const reader = new Reader(body);
  const count = Uint8Array.from(unsigned(reader.unsigned() + added));
  return Buffer.concat([count, body.subarray(reader.at), Uint8Array.from(entries)]);
}

function sized(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  return Buffer.concat([Uint8Array.from(unsigned(length)), ...parts]);
}

/** LEB128. */
function unsigned(value: number): number[] {
  const bytes: number[] = [];
  for (; value > 0x7f; value = Math.floor(value / 128)) bytes.push((value % 128) | 0x80);
  return [...bytes, value];
}

class Reader {
  constructor(
    private readonly bytes: Uint8Array,
    public at = 0,
  ) {}

  byte(): number {
    return this.bytes[this.at++] ?? unsupported();
  }

  unsigned(): number {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = this.byte();
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
    }
  }

  take(length: number): Uint8Array {
    const part = this.bytes.subarray(this.at, (this.at += length));
    return part.length === length ? part : unsupported();
  }
}

/** A defect of this package, not of a font. */
function unsupported(): never {
  throw new Error("The WebAssembly module cannot be metered.");
}
