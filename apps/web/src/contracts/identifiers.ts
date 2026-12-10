/**
 * Identifier grammars shared by routes, return targets, live transports and demo adapters.
 * Production identities are lowercase or uppercase UUIDv7 strings. Demo identities always start
 * with `demo_` and can never match the UUIDv7 grammar, so the two spaces cannot overlap.
 */

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Prefix carried by every identifier a demo adapter creates. */
export const DEMO_ID_PREFIX = "demo_";

/** Demo identifiers: `demo_` followed by 1–96 lowercase letters, digits or underscores. */
const DEMO_ID = /^demo_[a-z0-9_]{1,96}$/;

export type DemoId = `demo_${string}`;

/** True for a canonical production identity (UUIDv7, case-insensitive like the existing routes). */
export function isUuidV7(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_V7.test(value);
}

/** True for a well-formed demo identity. */
export function isDemoId(value: unknown): value is DemoId {
  return typeof value === "string" && DEMO_ID.test(value);
}

/**
 * True when a value looks like it belongs to the demo identity space, including malformed or
 * differently cased variants (`Demo_x`, `demo_../x`). Live boundaries refuse all of them.
 */
export function isDemoIdentifier(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.slice(0, DEMO_ID_PREFIX.length).toLowerCase() === DEMO_ID_PREFIX
  );
}
