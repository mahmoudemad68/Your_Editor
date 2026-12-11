"use client";

import { displayText, displayTextOr, isolateText } from "./text/display-text";
import type { MediaDetails } from "../project-contract";
import { formatDuration } from "./media-library";
import { Button } from "./ui/button";

/** Technical metadata from GET media details. Null fields stay unavailable. */
export function MediaDetailsPanel({
  details,
  refreshing,
  refreshError,
  onRefresh,
  technical = false,
  inspectionPending = false,
}: {
  details: MediaDetails;
  refreshing: boolean;
  refreshError?: string | null;
  onRefresh: () => void;
  technical?: boolean;
  inspectionPending?: boolean;
}) {
  const inspectionStatus = inspectionPending ? "pending" : details.inspectionStatus;
  return (
    <section
      className={`${technical ? "" : "mt-6"} min-w-0 rounded-8 border border-border-default bg-surface p-ui-16`}
      aria-live="polite"
      data-media-id={details.id}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {technical ? "Technical metadata" : "Media details"}
        </h2>
        <Button variant="secondary" onClick={onRefresh} aria-busy={refreshing}>
          Refresh details
        </Button>
      </div>
      {refreshError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          <bdi dir="auto">{displayText(refreshError)}</bdi>
        </p>
      ) : null}
      <p className="overflow-anywhere mt-2 text-sm text-muted">
        <bdi dir="auto">{displayTextOr(details.displayFilename ?? "", "Unavailable")}</bdi>
      </p>
      <p className="mt-2 text-sm">
        Inspection <span className="text-paper">{inspectionStatus}</span>
      </p>
      <p className="mt-2 text-sm">
        {
          {
            pending: "Awaiting validation",
            validated: "Validation passed",
            rejected: "Validation rejected",
          }[details.validationStatus]
        }
      </p>
      {inspectionStatus === "pending" ? (
        <p className="mt-2 max-w-xl text-sm text-muted">
          Inspection is pending. Live job status appears above as processing starts.
        </p>
      ) : null}
      {!technical && inspectionStatus === "failed" ? (
        <p className="overflow-anywhere mt-2 text-sm text-danger" role="alert">
          <bdi dir="auto">{failureText(details.inspectionError)}</bdi>
        </p>
      ) : null}
      {!technical && details.rejectionMessage ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          <bdi dir="auto">{displayText(details.rejectionMessage)}</bdi>
        </p>
      ) : null}
      <dl className="mt-4 grid min-w-0 gap-2 text-sm sm:grid-cols-2">
        <Detail label="Container" value={details.container} />
        <Detail label="Video codec" value={details.videoCodec} />
        <Detail label="Audio codec" value={details.audioCodec} />
        <Detail label="Stored resolution" value={resolution(details.width, details.height)} />
        <Detail
          label="Display resolution"
          value={resolution(details.displayWidth, details.displayHeight)}
        />
        <Detail label="Rotation" value={details.rotation} />
        <Detail
          label="Frame rate"
          value={frameRate(details.frameRateNumerator, details.frameRateDenominator)}
        />
        <Detail label="Frame-rate mode" value={details.frameRateMode} />
        {technical ? (
          <>
            <Detail
              label="Duration"
              value={details.duration === null ? null : formatDuration(details.duration)}
            />
            <Detail label="File size" value={null} />
          </>
        ) : (
          <Detail label="Duration (microseconds)" value={details.duration} />
        )}
        <Detail label="Color space" value={details.colorSpace} />
        <Detail label="Audio channels" value={details.audioChannels} />
        <Detail label="Sample rate" value={details.sampleRate} />
      </dl>
      <h3 className="mt-4 text-sm font-semibold">Streams</h3>
      {details.streams === null || details.streams.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Unavailable</p>
      ) : (
        <ul className="mt-2 min-w-0 space-y-2">
          {details.streams.map((stream, index) => (
            <li
              key={`${stream.codecType}-${index}`}
              className="overflow-anywhere text-sm text-muted"
            >
              {stream.codecType} {shown(stream.codecName)}
              {stream.width !== null && stream.height !== null
                ? ` ${stream.width}x${stream.height}`
                : ""}
              {stream.channels !== null ? ` ${stream.channels} ch` : ""}
              {stream.sampleRate !== null ? ` ${stream.sampleRate} Hz` : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Detail({ label, value }: { label: string; value: string | number | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className="overflow-anywhere text-paper">
        <bdi dir={value === null ? "auto" : "ltr"}>{shown(value)}</bdi>
      </dd>
    </div>
  );
}

function shown(value: string | number | null): string {
  if (value === null || value === "") {
    return "Unavailable";
  }
  return String(value);
}

function resolution(width: number | null, height: number | null): string | null {
  if (width === null || height === null) {
    return null;
  }
  return `${width}×${height}`;
}

function frameRate(numerator: string | null, denominator: string | null): string | null {
  if (numerator === null || denominator === null) {
    return null;
  }
  return `${numerator}/${denominator}`;
}

function failureText(error: string | null): string {
  if (error === null || error.length === 0 || error.length > 80 || error.includes("\n")) {
    return "Inspection failed.";
  }
  return `Inspection failed: ${isolateText(error)}`;
}
