import { FontRejected } from "@editagent/domain";
import { type Sfnt, requiredTable } from "./sfnt.js";

/** Type 2 charstring limits from Adobe Technical Notes #5176 and #5177, and OpenType CFF2. */
const MAX_SUBROUTINE_DEPTH = 10;
const MAX_STEMS = 96;
const STACK = { cff: 48, cff2: 513 } as const;
const MAX_FONT_DICTS = 256;
/**
 * Operators and numbers executed for one font. Subroutines let a small file ask for far more
 * than it holds. A 16 MiB font without subroutines cannot reach this.
 */
const MAX_STEPS = 1 << 24;

/** A counted list of byte ranges. Each range is checked when it is read. */
interface Index {
  readonly count: number;
  readonly end: number;
  item(index: number): DataView;
}

type Dict = ReadonlyMap<number, readonly number[]>;

interface Program {
  readonly subroutines: Index;
  readonly variationData: number;
}

// Dictionary operators. A two-byte operator is 0x0c00 plus its second byte.
const CHAR_STRINGS = 17;
const PRIVATE = 18;
const SUBROUTINES = 19;
const VARIATION_DATA = 22;
const VARIATION_STORE = 24;
const CHAR_STRING_TYPE = 0x0c06;
const FONT_DICTS = 0x0c24;
const FONT_DICT_SELECT = 0x0c25;

/**
 * Executes every charstring once, without drawing, and returns its contour count. The operand
 * stack, subroutine calls and hint masks must all be valid. Reads outside a structure throw
 * RangeError; every other defect throws FontRejected.
 */
export function readCff(font: Sfnt): Int32Array {
  const second = font.tables.has("CFF2");
  if (second && font.tables.has("CFF ")) malformed();
  const view = requiredTable(font, second ? "CFF2" : "CFF ");
  if (view.getUint8(0) !== (second ? 2 : 1)) malformed();

  let top: Dict;
  let global: Index;
  if (second) {
    const start = view.getUint8(2);
    const length = view.getUint16(3);
    top = readDict(slice(view, start, length));
    global = readIndex(view, start + length, true);
  } else {
    const names = readIndex(view, view.getUint8(2), false);
    const tops = readIndex(view, names.end, false);
    if (tops.count !== 1) malformed();
    top = readDict(tops.item(0));
    global = readIndex(view, readIndex(view, tops.end, false).end, false);
  }
  if ((top.get(CHAR_STRING_TYPE)?.at(-1) ?? 2) !== 2) malformed();

  const count = requiredTable(font, "maxp").getUint16(4);
  const charStrings = readIndex(view, offset(top, CHAR_STRINGS), second);
  if (charStrings.count !== count) malformed();

  const programs = [top];
  if (top.has(FONT_DICTS)) {
    const dicts = readIndex(view, offset(top, FONT_DICTS), second);
    if (dicts.count === 0 || dicts.count > MAX_FONT_DICTS) malformed();
    programs.length = 0;
    for (let index = 0; index < dicts.count; index++) programs.push(readDict(dicts.item(index)));
  } else if (second) malformed();
  const select = top.has(FONT_DICT_SELECT)
    ? readSelect(view, offset(top, FONT_DICT_SELECT), count)
    : null;
  if (select === null && programs.length > 1) malformed();

  const regions = second && top.has(VARIATION_STORE) ? readRegions(view, top) : [];
  const run = interpreter(
    second,
    global,
    programs.map((dict) => readProgram(view, dict, second)),
    regions,
  );
  const contours = new Int32Array(count);
  for (let glyph = 0; glyph < count; glyph++)
    contours[glyph] = run(charStrings.item(glyph), select === null ? 0 : select[glyph]!);
  return contours;
}

function interpreter(
  second: boolean,
  global: Index,
  programs: readonly Program[],
  regions: readonly number[],
): (code: DataView, program: number) => number {
  const limit = second ? STACK.cff2 : STACK.cff;
  const stack = new Float64Array(limit);
  let steps = 0;

  return (charString, selected) => {
    const program = programs[selected];
    if (program === undefined) malformed();
    let size = 0;
    let stems = 0;
    let contours = 0;
    // The first operator that clears the stack can carry the advance width. CFF2 has none.
    let widthKnown = second;
    let blended = false;
    let variationData = program!.variationData;

    const push = (value: number) => {
      if (size === limit) malformed();
      stack[size++] = value;
    };
    const pop = () => (size === 0 ? malformed() : stack[--size]!);
    /** Clears the stack and returns the operand count without a width. */
    const take = (hasWidth: boolean): number => {
      const operands = size - (!widthKnown && hasWidth ? 1 : 0);
      widthKnown = true;
      size = 0;
      return operands;
    };
    const move = (operands: number) => {
      if (take(size === operands + 1) !== operands) malformed();
      contours++;
    };
    const stem = () => {
      const operands = take(size % 2 === 1);
      stems += operands / 2;
      if (operands % 2 !== 0 || stems > MAX_STEMS) malformed();
      return operands;
    };
    const draw = (valid: boolean) => {
      if (!valid || contours === 0) malformed();
      size = 0;
    };
    const call = (subroutines: Index, depth: number): boolean => {
      const { count } = subroutines;
      const index = pop() + (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);
      if (depth === MAX_SUBROUTINE_DEPTH || !Number.isInteger(index) || index < 0 || index >= count)
        malformed();
      return execute(subroutines.item(index), depth + 1);
    };

    /** Whether the glyph ended. */
    const execute = (code: DataView, depth: number): boolean => {
      const end = code.byteLength;
      let at = 0;
      while (at < end) {
        if (++steps > MAX_STEPS) throw new FontRejected("resource_limit_exceeded");
        const op = code.getUint8(at++);
        if (op >= 32) {
          if (op < 247) push(op - 139);
          else if (op < 251) push((op - 247) * 256 + code.getUint8(at++) + 108);
          else if (op < 255) push((251 - op) * 256 - code.getUint8(at++) - 108);
          else {
            push(code.getInt32(at) / 65536);
            at += 4;
          }
          continue;
        }
        switch (op) {
          case 28:
            push(code.getInt16(at));
            at += 2;
            break;
          case 1: // hstem
          case 3: // vstem
          case 18: // hstemhm
          case 23: // vstemhm
            if (stem() === 0) malformed();
            break;
          case 19: // hintmask
          case 20: // cntrmask
            // Operands left here are vertical stems without their operator.
            stem();
            if (stems === 0) malformed();
            at += Math.ceil(stems / 8);
            if (at > end) malformed();
            break;
          case 21: // rmoveto
            move(2);
            break;
          case 4: // vmoveto
          case 22: // hmoveto
            move(1);
            break;
          case 5: // rlineto
            draw(size >= 2 && size % 2 === 0);
            break;
          case 6: // hlineto
          case 7: // vlineto
            draw(size >= 1);
            break;
          case 8: // rrcurveto
            draw(size >= 6 && size % 6 === 0);
            break;
          case 24: // rcurveline
            draw(size >= 8 && size % 6 === 2);
            break;
          case 25: // rlinecurve
            draw(size >= 8 && size % 2 === 0);
            break;
          case 26: // vvcurveto
          case 27: // hhcurveto
          case 30: // vhcurveto
          case 31: // hvcurveto
            draw(size >= 4 && size % 4 <= 1);
            break;
          case 10: // callsubr
            if (call(program!.subroutines, depth)) return true;
            break;
          case 29: // callgsubr
            if (call(global, depth)) return true;
            break;
          case 11: // return
            if (second || depth === 0) malformed();
            return false;
          case 14: {
            // endchar. Four operands place two glyphs named by their standard character codes.
            if (second) malformed();
            const accented = size === 4 || size === 5;
            if (accented)
              for (const character of [stack[size - 2]!, stack[size - 1]!])
                if (!Number.isInteger(character) || character < 0 || character > 255) malformed();
            const operands = take(size === 1 || size === 5);
            if (operands !== 0 && operands !== 4) malformed();
            return true;
          }
          case 15: // vsindex
            if (!second || blended) malformed();
            variationData = pop();
            if (size !== 0) malformed();
            break;
          case 16: {
            // blend: `values` defaults, then one delta per region for each. The defaults stay.
            const deltas = regions[variationData];
            if (!second || deltas === undefined) malformed();
            const values = pop();
            if (!Number.isInteger(values) || values < 0 || values * (deltas! + 1) > size)
              malformed();
            size -= values * deltas!;
            blended = true;
            break;
          }
          case 12:
            switch (code.getUint8(at++)) {
              case 12: {
                // div, the only arithmetic that font tools write.
                if (second) malformed();
                const divisor = pop();
                push(pop() / divisor);
                break;
              }
              case 34: // hflex
                draw(size === 7);
                break;
              case 35: // flex
                draw(size === 13);
                break;
              case 36: // hflex1
                draw(size === 9);
                break;
              case 37: // flex1
                draw(size === 11);
                break;
              default:
                malformed();
            }
            break;
          default:
            malformed();
        }
      }
      // Only CFF2 ends a glyph or a subroutine by running out of bytes.
      if (!second) malformed();
      return false;
    };

    execute(charString, 0);
    if (second && size !== 0) malformed();
    return contours;
  };
}

/** `wide` is the CFF2 form, whose count has four bytes. */
function readIndex(view: DataView, at: number, wide: boolean): Index {
  const count = wide ? view.getUint32(at) : view.getUint16(at);
  const header = at + (wide ? 4 : 2);
  if (count === 0) return { count, end: header, item: malformed };
  if (count > 0xffff) malformed();
  const width = view.getUint8(header);
  if (width < 1 || width > 4) malformed();
  // Offsets are relative to the byte before the data.
  const base = header + (count + 1) * width;
  const position = (index: number) => {
    let value = 0;
    for (let byte = 0; byte < width; byte++)
      value = value * 256 + view.getUint8(header + 1 + index * width + byte);
    if (value < 1) malformed();
    return base + value;
  };
  const end = position(count);
  if (position(0) !== base + 1 || end > view.byteLength) malformed();
  // Subroutines are read many times.
  const items = new Map<number, DataView>();
  return {
    count,
    end,
    item(index) {
      let item = items.get(index);
      if (item === undefined) {
        const start = position(index);
        const next = position(index + 1);
        if (next < start || next > end) malformed();
        items.set(index, (item = slice(view, start, next - start)));
      }
      return item;
    },
  };
}

function readDict(view: DataView): Dict {
  const entries = new Map<number, readonly number[]>();
  let operands: number[] = [];
  for (let at = 0; at < view.byteLength;) {
    const byte = view.getUint8(at++);
    if (byte <= 27) {
      const operator = byte === 12 ? 0x0c00 + view.getUint8(at++) : byte;
      entries.set(operator, operands);
      operands = [];
      continue;
    }
    if (operands.length === STACK.cff2) malformed();
    if (byte === 28) {
      operands.push(view.getInt16(at));
      at += 2;
    } else if (byte === 29) {
      operands.push(view.getInt32(at));
      at += 4;
    } else if (byte === 30) {
      // A real number ends at the first 0xf nibble. No field read here can be one.
      let digits: number;
      do digits = view.getUint8(at++);
      while (digits >> 4 !== 0xf && (digits & 0xf) !== 0xf);
      operands.push(NaN);
    } else if (byte >= 32 && byte <= 246) operands.push(byte - 139);
    else if (byte >= 247 && byte <= 250)
      operands.push((byte - 247) * 256 + view.getUint8(at++) + 108);
    else if (byte >= 251 && byte <= 254)
      operands.push((251 - byte) * 256 - view.getUint8(at++) - 108);
    else malformed();
  }
  return entries;
}

function readProgram(view: DataView, font: Dict, second: boolean): Program {
  const none: Program = {
    subroutines: { count: 0, end: 0, item: malformed },
    variationData: 0,
  };
  const range = font.get(PRIVATE);
  if (range === undefined) return none;
  const [size, start] = range;
  if (range.length !== 2 || !isOffset(size) || !isOffset(start)) malformed();
  const dict = readDict(slice(view, start!, size!));
  return {
    subroutines: dict.has(SUBROUTINES)
      ? readIndex(view, start! + offset(dict, SUBROUTINES), second)
      : none.subroutines,
    variationData: dict.has(VARIATION_DATA) ? offset(dict, VARIATION_DATA) : 0,
  };
}

/** The font dictionary of every glyph. */
function readSelect(view: DataView, at: number, count: number): Uint16Array {
  const selected = new Uint16Array(count);
  const format = view.getUint8(at);
  if (format === 0) {
    for (let glyph = 0; glyph < count; glyph++) selected[glyph] = view.getUint8(at + 1 + glyph);
    return selected;
  }
  if (format !== 3 && format !== 4) malformed();
  const wide = format === 4;
  const glyphAt = (position: number) =>
    wide ? view.getUint32(position) : view.getUint16(position);
  const ranges = glyphAt(at + 1);
  const size = wide ? 6 : 3;
  let position = at + (wide ? 5 : 3);
  if (ranges > count || glyphAt(position) !== 0) malformed();
  for (let range = 0; range < ranges; range++, position += size) {
    const first = glyphAt(position);
    const next = glyphAt(position + size);
    if (next <= first || next > count) malformed();
    selected.fill(wide ? view.getUint16(position + 4) : view.getUint8(position + 2), first, next);
  }
  if (glyphAt(position) !== count) malformed();
  return selected;
}

/** How many regions each variation data block has: the deltas of one blended value. */
function readRegions(view: DataView, top: Dict): number[] {
  // The store follows its own two-byte length.
  const start = offset(top, VARIATION_STORE) + 2;
  if (view.getUint16(start) !== 1) malformed();
  return Array.from({ length: view.getUint16(start + 6) }, (_, index) =>
    view.getUint16(start + view.getUint32(start + 8 + index * 4) + 4),
  );
}

function offset(dict: Dict, operator: number): number {
  const value = dict.get(operator)?.at(-1);
  if (!isOffset(value)) malformed();
  return value!;
}

function isOffset(value: number | undefined): boolean {
  return value !== undefined && Number.isInteger(value) && value >= 0;
}

function slice(view: DataView, start: number, length: number): DataView {
  if (start + length > view.byteLength) malformed();
  return new DataView(view.buffer, view.byteOffset + start, length);
}

function malformed(): never {
  throw new FontRejected("malformed_font");
}
