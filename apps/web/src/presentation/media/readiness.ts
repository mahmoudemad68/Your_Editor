import type { MediaJob } from "../../job-contract";
import type { LibraryItem } from "../../media-library-contract";

export type MediaReadiness =
  "queued" | "probing" | "transcribing" | "processing" | "failed" | "ready";

export const readinessLabels = {
  queued: ["Queued", "قيد الانتظار"],
  probing: ["Probing", "جارٍ الفحص"],
  transcribing: ["Transcribing", "جارٍ التفريغ"],
  processing: ["Processing", "قيد المعالجة"],
  failed: ["Failed", "تعذّرت المعالجة"],
  ready: ["Ready", "جاهز"],
} as const;

type JobState = Pick<MediaJob, "status"> | null | undefined;
type PreparedItem = Pick<LibraryItem, "validationStatus" | "inspectionStatus" | "previews">;

const hasPreviews = ({ previews }: PreparedItem) =>
  previews.proxy && previews.poster && previews.sprite;

/** Checked and accepted, but its previews are missing: only the derivation job tells why. */
export const awaitsDerivation = (item: PreparedItem) =>
  item.inspectionStatus === "completed" &&
  item.validationStatus === "validated" &&
  !hasPreviews(item);

/** The previews and speech audio will not appear unless someone retries their job. */
export const derivationStopped = (item: PreparedItem, derivation: JobState) =>
  awaitsDerivation(item) && (derivation?.status === "Failed" || derivation?.status === "Cancelled");

export function mediaReadiness(
  item: PreparedItem & Pick<LibraryItem, "demoStage">,
  {
    inspection: job,
    derivation,
  }: { readonly inspection?: JobState; readonly derivation?: JobState } = {},
  demo = false,
): MediaReadiness {
  if (item.validationStatus === "rejected") return "failed";
  if (demo && item.demoStage) return item.demoStage;
  if (
    item.inspectionStatus !== "completed" &&
    (job?.status === "Queued" || job?.status === "Retrying")
  )
    return "queued";
  if (item.inspectionStatus !== "completed" && job?.status === "Running") return "probing";
  if (item.inspectionStatus !== "completed" && job?.status === "Completed") return "processing";
  if (
    item.inspectionStatus === "failed" ||
    (item.inspectionStatus === "pending" &&
      (job?.status === "Failed" || job?.status === "Cancelled"))
  )
    return "failed";
  if (item.inspectionStatus === "pending") return "queued";
  if (item.validationStatus === "validated" && (demo || hasPreviews(item))) return "ready";
  return derivationStopped(item, derivation) ? "failed" : "processing";
}
