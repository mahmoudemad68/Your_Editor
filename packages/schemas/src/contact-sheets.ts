/** US-420: contact sheets of a finished render. The worker writes the manifest, the API reads it. */
import { z } from "zod";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const us = z.string().regex(/^(?:0|[1-9][0-9]{0,9})$/);
const count = z.number().int().min(0).max(108000);
/** Cells of one sheet, and the most frames that one render can have in its sheets. */
export const CONTACT_SHEET_COLUMNS = 4;
export const CONTACT_SHEET_CELLS = 12;
export const MAX_CONTACT_SHEET_FRAMES = 960;
/** The largest manifest of 960 frames is far below this. */
export const MAX_CONTACT_SHEET_MANIFEST_BYTES = 2097152;

export const ContactSheetReasonSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("cut"),
    /** 1-based position among the cut points of the timeline. */
    cut: count.min(1),
    side: z.enum(["before", "after"]),
    /** The cut point itself, in canonical timeline microseconds. */
    cutUs: us,
  }),
  z.strictObject({ kind: z.literal("component"), component: count.min(1), startUs: us }),
  z.strictObject({ kind: z.literal("interval") }),
]);
export type ContactSheetReason = z.infer<typeof ContactSheetReasonSchema>;

const FrameSchema = z.strictObject({
  /** Zero-based frame of the render, and its presentation time. */
  frame: count,
  timeUs: us,
  column: z
    .number()
    .int()
    .min(0)
    .max(CONTACT_SHEET_COLUMNS - 1),
  row: z
    .number()
    .int()
    .min(0)
    .max(CONTACT_SHEET_CELLS / CONTACT_SHEET_COLUMNS - 1),
  reasons: z.array(ContactSheetReasonSchema).min(1).max(128),
});
const sheet = {
  width: z.number().int().min(2).max(2048),
  height: z.number().int().min(2).max(2048),
  frames: z.array(FrameSchema).min(1).max(CONTACT_SHEET_CELLS),
};
const sheets = MAX_CONTACT_SHEET_FRAMES / CONTACT_SHEET_CELLS;
const shared = {
  schemaVersion: z.literal("1.0.0"),
  jobId: z.uuid(),
  /** SHA-256 of the MP4 that the frames were taken from. */
  renderSha256: hash,
  totalFrames: count.min(1),
  /** Distance of the regular samples; null when the cut points left no room for them. */
  intervalUs: us.nullable(),
  cutPoints: count,
  /** Cut points and components without a frame here, because the render has too many. */
  omittedCutPoints: count,
  omittedComponents: count,
  cell: z.strictObject({
    width: z.number().int().min(2).max(512),
    pictureHeight: z.number().int().min(2).max(512),
    labelHeight: z.number().int().min(2).max(64),
  }),
};
export const ContactSheetManifestV1Schema = z.strictObject({
  ...shared,
  sheets: z
    .array(z.strictObject({ ...sheet, sha256: hash, byteSize: z.number().int().min(1) }))
    .min(1)
    .max(sheets),
});
export type ContactSheetManifestV1 = z.infer<typeof ContactSheetManifestV1Schema>;

/** API response: the manifest with a short-lived link for each sheet. */
export const ContactSheetsResponseSchema = z.strictObject({
  ...shared,
  expiresInSeconds: z.number().int().min(1),
  sheets: z
    .array(z.strictObject({ ...sheet, url: z.string() }))
    .min(1)
    .max(sheets),
});
export type ContactSheetsResponse = z.infer<typeof ContactSheetsResponseSchema>;
export const contactSheetsOpenApiSchema = z.toJSONSchema(ContactSheetsResponseSchema, {
  target: "openapi-3.0",
});

/** The sheets lie beside the render: `<render>.mp4` has its sheets under `<render>/contact-sheets/`. */
export function contactSheetKeys(renderKey: string) {
  if (!/^renders\/[a-f0-9]{64}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.mp4$/.test(renderKey))
    throw new Error("Invalid render key.");
  const folder = `${renderKey.slice(0, -".mp4".length)}/contact-sheets`;
  return {
    manifest: `${folder}/manifest.json`,
    /** `index` is zero-based; the files count from 001. */
    sheet: (index: number) => `${folder}/${String(index + 1).padStart(3, "0")}.jpg`,
  };
}
