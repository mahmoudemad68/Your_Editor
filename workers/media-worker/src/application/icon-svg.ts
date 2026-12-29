/**
 * Accepts only drawings made of plain shapes (US-411). The whole file must match, so scripts,
 * styles, links, entities, comments, text and foreign elements have no way in. A file is refused,
 * never repaired.
 */
import { AssetRejected } from "./import-asset-pack.js";

const ELEMENTS = new Set(["g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
const ATTRIBUTES = new Set(
  (
    "width height fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule " +
    "opacity transform d points cx cy r rx ry x y x1 y1 x2 y2"
  ).split(" "),
);
const TAG = /<(\/?)([a-z]+)((?:\s+[A-Za-z][A-Za-z0-9-]*="[^"<>&]*")*)\s*(\/?)>\s*/y;
/** No colon, quote or slash, so a value cannot hold a URL. */
const VALUE = /^[A-Za-z0-9#.,()\s+-]*$/;
const NAMESPACE = "http://www.w3.org/2000/svg";
const MAX_ELEMENTS = 500;
const MAX_DEPTH = 16;
/** Bounds for a later renderer. The canvas is at most 9999 by 9999, as in the viewBox. */
const LENGTH = /^(?:[1-9]\d{0,3}(?:\.\d{1,3})?(?:px)?|1em)$/;
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi;
const MAX_NUMBER = 100_000;
const TRANSFORM =
  /^\s*(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE.,\s+-]*\)[\s,]*)*$/;
/** How much all transforms around one element may enlarge it together. */
const MAX_ENLARGEMENT = 1000;

export function inspectIcon(source: string): { readonly width: number; readonly height: number } {
  const text = source.trim();
  const open: { name: string; enlargement: number }[] = [];
  let size: { width: number; height: number } | undefined;
  let elements = 0;
  TAG.lastIndex = 0;
  while (TAG.lastIndex < text.length) {
    // Text after the closing </svg> or a second root ends here.
    if (elements > 0 && open.length === 0) throw unsafe();
    const [, closing, name, attributes = "", selfClosing] = TAG.exec(text) ?? [];
    if (name === undefined) throw unsafe();
    if (closing) {
      if (attributes || selfClosing || open.pop()?.name !== name) throw unsafe();
      continue;
    }
    if (++elements > MAX_ELEMENTS) throw unsafe();
    const root = elements === 1;
    if (root ? name !== "svg" : !ELEMENTS.has(name)) throw unsafe();
    const values = attributeValues(attributes, root);
    if (root) size = viewBox(values);
    const enlargement =
      (open.at(-1)?.enlargement ?? 1) * transformEnlargement(values.get("transform") ?? "");
    if (!(enlargement <= MAX_ENLARGEMENT)) throw unsafe();
    if (!selfClosing && open.push({ name, enlargement }) > MAX_DEPTH) throw unsafe();
  }
  if (size === undefined || open.length > 0) throw unsafe();
  return size;
}

function attributeValues(text: string, root: boolean): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const [, name = "", value = ""] of text.matchAll(/([A-Za-z][A-Za-z0-9-]*)="([^"]*)"/g)) {
    const allowed =
      root && name === "xmlns"
        ? value === NAMESPACE
        : (ATTRIBUTES.has(name) || (root && name === "viewBox")) &&
          VALUE.test(value) &&
          !/url\s*\(/i.test(value);
    if (!allowed || values.has(name)) throw unsafe();
    // A colour such as #1e9999 is not a number.
    const paint = name === "fill" || name === "stroke" || name === "xmlns";
    if (!paint && numbers(value).some((number) => number > MAX_NUMBER)) throw unsafe();
    if (root && (name === "width" || name === "height") && !LENGTH.test(value)) throw unsafe();
    values.set(name, value);
  }
  return values;
}

function numbers(text: string): number[] {
  return (text.match(NUMBER) ?? []).map(Number);
}

/** An upper bound, never below 1, so a small scale cannot hide a large one. */
function transformEnlargement(text: string): number {
  if (!TRANSFORM.test(text)) throw unsafe();
  let result = 1;
  for (const [, name, list = ""] of text.matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const values = numbers(list);
    if (name === "scale") result *= Math.max(1, ...values);
    if (name === "matrix")
      result *= Math.max(
        1,
        values.slice(0, 4).reduce((a, b) => a + b, 0),
      );
    if (name === "skewX" || name === "skewY")
      result *= 1 + Math.abs(Math.tan(((values[0] ?? 0) * Math.PI) / 180));
  }
  return result;
}

function viewBox(values: ReadonlyMap<string, string>): { width: number; height: number } {
  const match = /^0 0 ([1-9]\d{0,3}) ([1-9]\d{0,3})$/.exec(values.get("viewBox") ?? "");
  if (match === null || !values.has("xmlns")) throw unsafe();
  return { width: Number(match[1]), height: Number(match[2]) };
}

function unsafe(): AssetRejected {
  return new AssetRejected("unsafe_icon");
}
