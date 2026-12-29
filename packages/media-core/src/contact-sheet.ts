/** Contact sheet pictures (US-420). The FFmpeg build has no text filter and no font library, so the
 * labels are drawn here with a small bitmap font and reach FFmpeg as PNG files. */
import { crc32, deflateSync } from "node:zlib";
import {
  boundedNumber,
  localMediaPath,
  secondsFromUs,
  validateFilterGraph,
} from "./ffmpeg-builder.js";
import type { FrameDecode } from "./frame-decodes.js";

/** The label is one more strip of the same height as those that a picture is cut into, because
 * `tile` can only stack pictures of equal size. */
export interface ContactSheetCell {
  readonly width: number;
  readonly pictureHeight: number;
  readonly labelHeight: number;
}
export interface ExtractedFrames {
  readonly input: string;
  readonly output: string;
  /** What to decode of a constant-rate render that starts at zero, from `planFrameDecodes`. */
  readonly decode: FrameDecode;
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  readonly cell: ContactSheetCell;
}
export interface SheetPicture {
  /** A file of `buildFrameExtractionArgs` and the position of the picture in it. */
  readonly file: string;
  readonly index: number;
  readonly label: string;
}
const MAX_FRAMES_PER_FILE = 1024;
/** An input here is a file of this module, so its format is forced instead of probed. */
const input = (format: string, file: string, options: readonly string[] = []) => [
  "-threads",
  "1",
  "-protocol_whitelist",
  "file",
  "-f",
  format,
  ...options,
  "-i",
  localMediaPath(file),
];
/** Pictures are kept at 25 per second. Half a picture early, so that the wanted one comes first. */
const pictureSeek = (index: number) =>
  index === 0 ? [] : ["-ss", secondsFromUs(BigInt(2 * index - 1) * 20000n)];
const HEAD = [
  "-hide_banner",
  "-nostdin",
  "-y",
  "-loglevel",
  "error",
  "-filter_threads",
  "1",
  "-filter_complex_threads",
  "1",
] as const;

function strips(cell: ContactSheetCell): number {
  boundedNumber(cell.width, 2, 512, true);
  boundedNumber(cell.pictureHeight, 2, 512, true);
  boundedNumber(cell.labelHeight, 2, 64, true);
  const count = cell.pictureHeight / cell.labelHeight;
  // Even strips keep the chroma samples of the picture in place.
  if (cell.width % 2 || cell.labelHeight % 2 || !Number.isInteger(count) || count > 19)
    throw new Error("Invalid contact sheet cell.");
  return count;
}

/** Decodes from a keyframe to the last wanted frame and writes the wanted ones, small and lossless. */
export function buildFrameExtractionArgs(e: ExtractedFrames): readonly string[] {
  strips(e.cell);
  const n = boundedNumber(e.frameRate.numerator, 1, 60000, true),
    d = boundedNumber(e.frameRate.denominator, 1, 1001, true),
    keyframe = boundedNumber(e.decode.keyframe, 0, 107999, true),
    { positions, referencesOnly } = e.decode;
  if (positions.length < 1 || positions.length > MAX_FRAMES_PER_FILE)
    throw new Error("Invalid contact sheet frame count.");
  positions.forEach((position, i) => {
    boundedNumber(position, 0, 107999, true);
    if (i > 0 && position <= positions[i - 1]!)
      throw new Error("Contact sheet frames out of order.");
  });
  const groups: string[] = [];
  for (let i = 0; i < positions.length; i += 32)
    groups.push(
      `(${positions
        .slice(i, i + 32)
        .map((position) => `between(n,${position},${position})`)
        .join("+")})`,
    );
  const { width, pictureHeight: height } = e.cell;
  const graph = `select='${groups.join("+")}',scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x202020,setsar=1,settb=expr=1/25,setpts=N`;
  validateFilterGraph(graph);
  // Half a frame late, so that rounding cannot select the keyframe before. Without the accurate
  // seek nothing is dropped, and position 0 is the keyframe itself.
  const seek =
    keyframe === 0
      ? []
      : ["-ss", secondsFromUs((BigInt(2 * keyframe + 1) * 500000n * BigInt(d)) / BigInt(n))];
  return Object.freeze([
    ...HEAD,
    "-threads",
    "1",
    ...(referencesOnly ? ["-skip_frame", "noref"] : []),
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    "mov",
    "-f",
    "mov",
    "-noaccurate_seek",
    ...seek,
    "-i",
    localMediaPath(e.input),
    "-map",
    "0:v:0",
    "-an",
    "-vf",
    graph,
    "-frames:v",
    String(positions.length),
    "-r",
    "25",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "ultrafast",
    "-qp",
    "0",
    // Every picture is a keyframe: a sheet reads only its own.
    "-g",
    "1",
    "-threads",
    "1",
    "-f",
    "matroska",
    localMediaPath(e.output),
  ]);
}

/** One JPEG: the pictures from left to right and top to bottom, each above its label. */
export function buildContactSheetArgs(r: {
  readonly pictures: readonly SheetPicture[];
  readonly columns: number;
  readonly cell: ContactSheetCell;
  readonly output: string;
}): readonly string[] {
  const count = strips(r.cell),
    total = r.pictures.length;
  boundedNumber(r.columns, 1, 5, true);
  // Two inputs for each picture have to stay inside the executor's argument limit.
  boundedNumber(total, 1, 12, true);
  const { width, labelHeight: height } = r.cell,
    rows = Math.ceil(total / r.columns),
    clock = "settb=expr=1/25,setpts=N,setsar=1",
    graph = r.pictures.flatMap((p, i) => {
      boundedNumber(p.index, 0, MAX_FRAMES_PER_FILE - 1, true);
      return [
        `[${i}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=${count - 1},crop=${width}:${height}:0:n*${height},${clock}[p${i}]`,
        `[${total + i}:v:0]${clock}[l${i}]`,
      ];
    });
  // Asking for every cell makes `tile` paint the unused ones; with fewer it leaves them undefined.
  graph.push(
    r.pictures.map((_, i) => `[p${i}][l${i}]`).join("") +
      `concat=n=${2 * total}:v=1:a=0,tile=1x${count + 1}:nb_frames=${count + 1},tile=${r.columns}x${rows}:nb_frames=${r.columns * rows}[sheet]`,
  );
  const filters = graph.join(";");
  validateFilterGraph(filters, true);
  return Object.freeze([
    ...HEAD,
    ...r.pictures.flatMap((p) => input("matroska", p.file, pictureSeek(p.index))),
    ...r.pictures.flatMap((p) => input("png_pipe", p.label)),
    "-filter_complex",
    filters,
    "-map",
    "[sheet]",
    "-frames:v",
    "1",
    "-c:v",
    "mjpeg",
    "-q:v",
    "3",
    "-threads",
    "1",
    "-f",
    "image2",
    "-update",
    "1",
    localMediaPath(r.output),
  ]);
}

/** 5 x 7 glyphs, one number for each row with the leftmost pixel in bit 4. */
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 2, 4, 8, 31],
  "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  ":": [0, 12, 12, 0, 12, 12, 0],
  ".": [0, 0, 0, 0, 0, 12, 12],
  "-": [0, 0, 0, 31, 0, 0, 0],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  I: [14, 4, 4, 4, 4, 4, 14],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 17, 25, 21, 19, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
};
const SCALE = 2,
  ADVANCE = 6 * SCALE,
  LINE = 8 * SCALE,
  MARGIN = 4;

/** Two short lines, white on black. A line that does not fit is refused, never cut. */
export function drawContactSheetLabel(
  cell: ContactSheetCell,
  lines: readonly [string, string],
): Buffer {
  strips(cell);
  const { width, labelHeight: height } = cell;
  if (height < MARGIN + 2 * LINE) throw new Error("Contact sheet label is too low.");
  // Each row starts with PNG filter type 0; colour keeps the pictures beside it in colour.
  const stride = 1 + width * 3,
    pixels = Buffer.alloc(stride * height);
  lines.forEach((line, row) => {
    if (MARGIN + line.length * ADVANCE - SCALE > width)
      throw new Error("Contact sheet label is too long.");
    Array.from(line).forEach((character, column) => {
      const glyph = Object.hasOwn(GLYPHS, character) ? GLYPHS[character] : undefined;
      if (!glyph) throw new Error("Unsupported contact sheet label character.");
      for (let y = 0; y < 7 * SCALE; y++)
        for (let x = 0; x < 5 * SCALE; x++)
          if ((glyph[Math.floor(y / SCALE)]! >> (4 - Math.floor(x / SCALE))) & 1) {
            const at = (MARGIN + row * LINE + y) * stride + 1 + (MARGIN + column * ADVANCE + x) * 3;
            pixels.fill(255, at, at + 3);
          }
    });
  });
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]),
    size = Buffer.alloc(4),
    sum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
}
