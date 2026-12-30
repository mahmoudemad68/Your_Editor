import type { JobEvent } from "@editagent/schemas";
import type { Status } from "../ui/badge";

export interface ActivityItem {
  event: JobEvent;
  job: "inspection" | "analysis" | "render" | "media";
  status: Exclude<Status, "demo">;
  progress?: number;
}

const statusFor = {
  Queued: "queued",
  Running: "processing",
  Retrying: "queued",
  Completed: "ready",
  Failed: "failed",
  Cancelled: "cancelled",
} as const;

export function isActive(item: ActivityItem): boolean {
  return item.status === "queued" || item.status === "processing";
}

function jobKind(type: string): ActivityItem["job"] | undefined {
  if (type === "render.remotion") return "render";
  if (type === "media.inspect") return "inspection";
  if (
    [
      "analysis.audio.v1",
      "analysis.transcript.v1",
      "analysis.speech.v1",
      "analysis.faces.v1",
    ].includes(type)
  )
    return "analysis";
  if (type === "media.proxy") return "media";
  return undefined;
}

export function applyJobEvent(
  items: readonly ActivityItem[],
  projectId: string,
  event: JobEvent,
): readonly ActivityItem[] {
  const job = jobKind(event.jobType);
  if (!job || event.projectId !== projectId) return items;
  const previous = items.find((item) => item.event.jobId === event.jobId);
  if (
    previous &&
    (previous.event.sequence >= event.sequence || previous.event.attempt > event.attempt)
  )
    return items;
  if (previous && !isActive(previous) && previous.event.attempt === event.attempt) return items;

  const status = event.kind === "progress" ? "processing" : statusFor[event.status];
  const progress =
    event.kind === "progress"
      ? event.percentage
      : status === "processing" && previous?.event.attempt === event.attempt
        ? previous.progress
        : undefined;

  const remaining = items.filter((item) => item.event.jobId !== event.jobId);
  // Keep observed active jobs. Bound recently completed activity for long-lived workspaces.
  const recent = remaining
    .filter((item) => !isActive(item))
    .slice(0, isActive({ event, job, status }) ? 32 : 31);
  const item: ActivityItem = {
    event,
    job,
    status,
    ...(progress === undefined ? {} : { progress }),
  };
  return [item, ...remaining.filter(isActive), ...recent];
}
