/** Subject track input of auto-reframing. US-207 will produce it; until then callers may only
 * have none. The content is untrusted detector output. See docs/contracts/subject-track.md. */
import { DomainError } from "../../kernel/error.js";
import { uuidV7 } from "../../kernel/id.js";
import { microseconds } from "../../kernel/time.js";
import { object, list, text, numeric } from "./validation.js";

export interface SubjectObservation {
  atUs: string;
  /** Box in display-oriented source pixels, inside the picture. */
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
}
export interface SubjectSegment {
  startUs: string;
  endUs: string;
  /** One per frame or sparser; the box moves linearly between two observations. */
  observations: SubjectObservation[];
}
export interface SubjectTrackV1 {
  schemaVersion: "1.0.0";
  assetId: string;
  sourceSha256: string;
  sourceDurationUs: string;
  width: number;
  height: number;
  producer: { name: string; version: string };
  /** Where the one subject is visible. There is no subject outside these ranges. */
  segments: SubjectSegment[];
}
export const MAX_SUBJECT_OBSERVATIONS = 108000;
export const MAX_SUBJECT_SEGMENTS = 4096;
/** Consumers ignore observations below this. */
export const MIN_SUBJECT_CONFIDENCE = 0.5;
/** Bounds the frames that planning visits. */
const MAX_DURATION_US = 3_600_000_000n;
/** Normalized detector boxes can leave the picture by a rounding error, not by more. */
const EDGE_TOLERANCE = 0.001;

export function parseSubjectTrack(value: unknown): SubjectTrackV1 {
  const d = object(value, [
    "schemaVersion",
    "assetId",
    "sourceSha256",
    "sourceDurationUs",
    "width",
    "height",
    "producer",
    "segments",
  ]);
  if (d.schemaVersion !== "1.0.0")
    throw new DomainError("Unsupported subject track schema version.");
  if (typeof d.sourceSha256 !== "string" || !/^[0-9a-f]{64}$(?![\s\S])/.test(d.sourceSha256))
    throw new DomainError("Invalid subject track source hash.");
  const duration = microseconds(d.sourceDurationUs as string),
    width = numeric(d.width, 2, 16384, true),
    height = numeric(d.height, 2, 16384, true),
    p = object(d.producer, ["name", "version"]),
    producer = { name: text(p.name), version: text(p.version) };
  if (duration > MAX_DURATION_US) throw new DomainError("Subject track source is too long.");
  if (producer.name.length > 128 || producer.version.length > 128)
    throw new DomainError("Subject track producer is too long.");
  const raw = list(d.segments);
  if (raw.length > MAX_SUBJECT_SEGMENTS) throw new DomainError("Too many subject segments.");
  let total = 0,
    previous = 0n;
  const segments = raw.map((item): SubjectSegment => {
    const s = object(item, ["startUs", "endUs", "observations"]),
      start = microseconds(s.startUs as string),
      end = microseconds(s.endUs as string),
      input = list(s.observations);
    if (start < previous || end <= start || end > duration)
      throw new DomainError("Subject segments must be ordered, disjoint and inside the source.");
    previous = end;
    total += input.length;
    if (input.length === 0 || total > MAX_SUBJECT_OBSERVATIONS)
      throw new DomainError("Subject observations are missing or exceed their bound.");
    let last = -1n;
    const observations = input.map((entry) => {
      const o = object(entry, ["atUs", "x", "y", "width", "height", "confidence"]),
        at = microseconds(o.atUs as string),
        x = numeric(o.x, 0, width),
        y = numeric(o.y, 0, height),
        w = numeric(o.width, 0, width),
        h = numeric(o.height, 0, height);
      if (at < start || at > end || at <= last)
        throw new DomainError("Subject observations must be ordered inside their segment.");
      last = at;
      if (w === 0 || h === 0 || x + w > width + EDGE_TOLERANCE || y + h > height + EDGE_TOLERANCE)
        throw new DomainError("Subject box is empty or outside the picture.");
      return {
        atUs: String(at),
        x,
        y,
        width: w,
        height: h,
        confidence: numeric(o.confidence, 0, 1),
      };
    });
    return { startUs: String(start), endUs: String(end), observations };
  });
  return {
    schemaVersion: "1.0.0",
    assetId: uuidV7(text(d.assetId)),
    sourceSha256: d.sourceSha256,
    sourceDurationUs: String(duration),
    width,
    height,
    producer,
    segments,
  };
}
