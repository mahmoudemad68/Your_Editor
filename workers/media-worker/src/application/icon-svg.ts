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

export function inspectIcon(source: string): { readonly width: number; readonly height: number } {
  const text = source.trim();
  const open: string[] = [];
  let size: { width: number; height: number } | undefined;
  let elements = 0;
  TAG.lastIndex = 0;
  while (TAG.lastIndex < text.length) {
    // Text after the closing </svg> or a second root ends here.
    if (elements > 0 && open.length === 0) throw unsafe();
    const [, closing, name, attributes = "", selfClosing] = TAG.exec(text) ?? [];
    if (name === undefined) throw unsafe();
    if (closing) {
      if (attributes || selfClosing || open.pop() !== name) throw unsafe();
      continue;
    }
    if (++elements > MAX_ELEMENTS) throw unsafe();
    const root = elements === 1;
    if (root ? name !== "svg" : !ELEMENTS.has(name)) throw unsafe();
    const values = attributeValues(attributes, root);
    if (root) size = viewBox(values);
    if (!selfClosing && open.push(name) > MAX_DEPTH) throw unsafe();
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
    values.set(name, value);
  }
  return values;
}

function viewBox(values: ReadonlyMap<string, string>): { width: number; height: number } {
  const match = /^0 0 ([1-9]\d{0,3}) ([1-9]\d{0,3})$/.exec(values.get("viewBox") ?? "");
  if (match === null || !values.has("xmlns")) throw unsafe();
  return { width: Number(match[1]), height: Number(match[2]) };
}

function unsafe(): AssetRejected {
  return new AssetRejected("unsafe_icon");
}
