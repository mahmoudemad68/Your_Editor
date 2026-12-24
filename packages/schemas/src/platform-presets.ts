/** US-308: platform presets are data. `platform-presets.json` holds the SRS section 9 values and is
 * the only file that a new preset changes. A new aspect ratio is not a preset change: the
 * reframe tool has to support it first. */
import { z } from "zod";
import data from "./platform-presets.json";

export const platformPresetId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
// The check below reads these as integers, so a malformed one has to stop the parse first.
const us = z.string().regex(/^[1-9][0-9]{0,9}$/, { abort: true });
const inset = z.number().int().min(0).max(450);
const AspectSchema = z.enum(["9:16", "1:1", "16:9"]);
const SIZES = {
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
} as const satisfies Record<z.infer<typeof AspectSchema>, { width: number; height: number }>;

/** What the finished video has to be. An EditPlan keeps a copy, so a run whose preset changes
 * before a restart stops instead of mixing two versions. */
export const PlatformOutputSchema = z.strictObject({
  width: z.number().int().min(2).max(1920),
  height: z.number().int().min(2).max(1920),
  aspect: AspectSchema,
  maxDurationUs: us,
  /** Insets from the frame edges that captions and titles must stay out of. */
  safeZonePermille: z.strictObject({ left: inset, right: inset, top: inset, bottom: inset }),
  loudness: z.strictObject({
    integratedLufs: z.number().min(-36).max(-5),
    toleranceLu: z.number().min(0.1).max(5),
    maxTruePeakDbtp: z.number().min(-9).max(0),
  }),
});
export type PlatformOutput = z.infer<typeof PlatformOutputSchema>;
export const PlatformPresetSchema = PlatformOutputSchema.extend({
  id: platformPresetId,
  /** How a creator may call it. Shown to the model as data. */
  names: z
    .array(z.string().regex(/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} -]{0,39}$/u))
    .min(1)
    .max(8),
  /** Used when the request names no duration. */
  defaultDurationUs: us,
}).superRefine((p, context) => {
  const size = SIZES[p.aspect];
  if (p.width !== size.width || p.height !== size.height)
    context.addIssue({ code: "custom", message: "The frame size does not match the aspect." });
  if (BigInt(p.defaultDurationUs) > BigInt(p.maxDurationUs))
    context.addIssue({ code: "custom", message: "The default duration is above the cap." });
});
export type PlatformPreset = z.infer<typeof PlatformPresetSchema>;
export const PlatformPresetsSchema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  presets: z
    .array(PlatformPresetSchema)
    .min(1)
    .max(32)
    .refine((p) => new Set(p.map((x) => x.id)).size === p.length, "Preset ids must be unique."),
});
export const platformPresets: readonly PlatformPreset[] = PlatformPresetsSchema.parse(data).presets;
