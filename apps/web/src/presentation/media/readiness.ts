import type { InspectionJob } from "../../job-contract";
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

export function mediaReadiness(
  item: Pick<LibraryItem, "validationStatus" | "inspectionStatus" | "previews" | "demoStage">,
  job?: InspectionJob | null,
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
  if (
    item.validationStatus === "validated" &&
    (demo || (item.previews.proxy && item.previews.poster && item.previews.sprite))
  )
    return "ready";
  return "processing";
}
