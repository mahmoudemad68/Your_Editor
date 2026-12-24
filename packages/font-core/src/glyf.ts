import { FontRejected } from "@editagent/domain";
import { type Sfnt, requiredTable } from "./sfnt.js";
import type { Work } from "./work.js";

/** The deepest nesting the TrueType specification allows. Real fonts use one or two levels. */
const MAX_COMPONENT_DEPTH = 16;
/** Both count a composite fully expanded, so nesting cannot multiply a small file. */
const MAX_COMPONENTS = 1024;
const MAX_POINTS = 0xffff;

const WORD_ARGUMENTS = 0x1;
const OFFSET_ARGUMENTS = 0x2;
const ONE_SCALE = 0x8;
const MORE_COMPONENTS = 0x20;
const TWO_SCALES = 0x40;
const TWO_BY_TWO = 0x80;
const INSTRUCTIONS = 0x100;

const POINT_REPEATS = 0x8;

/** Side bearing and advance points that follow a glyph's own points. */
const PHANTOM_POINTS = 4;

/**
 * Walks every TrueType glyph once and returns its contour count, -1 for a composite. Reads
 * outside a glyph throw RangeError; every other defect throws FontRejected.
 */
export function readGlyf(font: Sfnt, work: Work): Int32Array {
  const count = requiredTable(font, "maxp").getUint16(4);
  // One visit for each glyph here and in `loca`.
  work.charge(2 * count);
  const glyf = requiredTable(font, "glyf");
  const locations = readLoca(font, count, glyf.byteLength);
  const contours = new Int32Array(count);
  const points = new Int32Array(count);
  const components = new Int32Array(count);
  const depths = new Uint8Array(count);
  const states = new Uint8Array(count);
  const OPEN = 1;
  const DONE = 2;

  const visit = (glyph: number, nesting: number): void => {
    if (states[glyph] === DONE) return;
    // An open glyph is one of its own components.
    if (states[glyph] === OPEN) malformed();
    if (nesting > MAX_COMPONENT_DEPTH) throw new FontRejected("resource_limit_exceeded");
    states[glyph] = OPEN;
    const start = locations[glyph]!;
    const length = locations[glyph + 1]! - start;
    if (length > 0) {
      const view = new DataView(glyf.buffer, glyf.byteOffset + start, length);
      const declared = view.getInt16(0);
      view.getInt16(8); // The bounding box is present.
      if (declared < -1) malformed();
      contours[glyph] = declared;
      if (declared > 0) points[glyph] = simplePoints(view, declared, work);
      else if (declared === -1) composite(glyph, view, nesting);
    }
    states[glyph] = DONE;
  };

  const composite = (glyph: number, view: DataView, nesting: number): void => {
    let at = 10;
    let flags: number;
    do {
      work.charge(1);
      flags = view.getUint16(at);
      const child = view.getUint16(at + 2);
      if (child >= count) malformed();
      visit(child, nesting + 1);
      const words = (flags & WORD_ARGUMENTS) !== 0;
      if ((flags & OFFSET_ARGUMENTS) === 0) {
        // The arguments are a point placed so far and a point of the component, to be aligned.
        const placed = words ? view.getUint16(at + 4) : view.getUint8(at + 4);
        const own = words ? view.getUint16(at + 6) : view.getUint8(at + 5);
        if (placed >= points[glyph]! + PHANTOM_POINTS || own >= points[child]! + PHANTOM_POINTS)
          malformed();
      }
      at += words ? 8 : 6;
      if (flags & ONE_SCALE) at += 2;
      else if (flags & TWO_SCALES) at += 4;
      else if (flags & TWO_BY_TWO) at += 8;
      if (at > view.byteLength) malformed();
      points[glyph]! += points[child]!;
      components[glyph]! += components[child]! + 1;
      depths[glyph] = Math.max(depths[glyph]!, depths[child]! + 1);
      if (
        points[glyph]! > MAX_POINTS ||
        components[glyph]! > MAX_COMPONENTS ||
        depths[glyph]! > MAX_COMPONENT_DEPTH
      )
        throw new FontRejected("resource_limit_exceeded");
    } while (flags & MORE_COMPONENTS);
    if (flags & INSTRUCTIONS && at + 2 + view.getUint16(at) > view.byteLength) malformed();
  };

  for (let glyph = 0; glyph < count; glyph++) visit(glyph, 0);
  return contours;
}

/** Glyph offsets that never go backwards or leave `glyf`. */
function readLoca(font: Sfnt, count: number, limit: number): Uint32Array {
  const loca = requiredTable(font, "loca");
  const long = requiredTable(font, "head").getUint16(50) === 1;
  const locations = new Uint32Array(count + 1);
  for (let index = 0; index <= count; index++) {
    const at = long ? loca.getUint32(index * 4) : loca.getUint16(index * 2) * 2;
    if (at > limit || (index > 0 && at < locations[index - 1]!)) malformed();
    locations[index] = at;
  }
  return locations;
}

/** Contour ends rise, and instructions, flags and coordinates all fit the glyph. */
function simplePoints(view: DataView, contours: number, work: Work): number {
  work.charge(contours);
  let at = 10;
  let points = 0;
  for (let index = 0; index < contours; index++, at += 2) {
    const last = view.getUint16(at);
    if (last < points) malformed();
    points = last + 1;
  }
  at += 2 + view.getUint16(at);
  let coordinates = 0;
  for (let seen = 0; seen < points;) {
    work.charge(1);
    const flag = view.getUint8(at++);
    const run = flag & POINT_REPEATS ? view.getUint8(at++) + 1 : 1;
    seen += run;
    if (seen > points) malformed();
    coordinates += run * (coordinateBytes(flag >> 1) + coordinateBytes(flag >> 2));
  }
  if (at + coordinates > view.byteLength) malformed();
  return points;
}

/** Bit 0: one byte. Otherwise bit 3: no byte, the coordinate is unchanged. Otherwise two. */
function coordinateBytes(flag: number): number {
  return flag & 1 ? 1 : flag & 8 ? 0 : 2;
}

function malformed(): never {
  throw new FontRejected("malformed_font");
}
