"use client";

import { contentLanguage } from "./text/content-language";
import { useMediaCopy } from "./media/copy";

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
  const copyText = useMediaCopy();
  const inspectionStatus = inspectionPending ? "pending" : details.inspectionStatus;
  return (
    <section
      className={`${technical ? "" : "mt-6"} min-w-0 rounded-8 border border-border-default bg-surface p-ui-16`}
      aria-live="polite"
      data-media-id={details.id}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {technical ? copyText("Technical metadata") : copyText("Media details")}
        </h2>
        <Button variant="secondary" onClick={onRefresh} aria-busy={refreshing}>
          {copyText("Refresh details")}
        </Button>
      </div>
      {refreshError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          <bdi dir="auto" lang={contentLanguage(copyText(refreshError))}>
            {displayText(copyText(refreshError))}
          </bdi>
        </p>
      ) : null}
      <p className="overflow-anywhere mt-2 text-sm text-muted">
        <bdi dir="auto" lang={contentLanguage(details.displayFilename ?? "")}>
          {displayTextOr(details.displayFilename ?? "", copyText("Unavailable"))}
        </bdi>
      </p>
      <p className="mt-2 text-sm">
        {copyText("Inspection") + " "}
        <span className="text-paper">{copyText(inspectionStatus)}</span>
      </p>
      <p className="mt-2 text-sm">
        {
          {
            pending: copyText("Awaiting validation"),
            validated: copyText("Validation passed"),
            rejected: copyText("Validation rejected"),
          }[details.validationStatus]
        }
      </p>
      {inspectionStatus === "pending" ? (
        <p className="mt-2 max-w-xl text-sm text-muted">
          {copyText("Inspection is pending. Live job status appears above as processing starts.")}
        </p>
      ) : null}
      {!technical && inspectionStatus === "failed" ? (
        <p className="overflow-anywhere mt-2 text-sm text-danger" role="alert">
          {details.inspectionError &&
          details.inspectionError.length <= 80 &&
          !details.inspectionError.includes("\n") ? (
            <>
              {copyText("Inspection failed: ")}
              <bdi dir="auto" lang={contentLanguage(details.inspectionError)}>
                {isolateText(details.inspectionError)}
              </bdi>
            </>
          ) : (
            copyText("Inspection failed.")
          )}
        </p>
      ) : null}
      {!technical && details.rejectionMessage ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          <bdi dir="auto" lang={contentLanguage(copyText(details.rejectionMessage))}>
            {displayText(copyText(details.rejectionMessage))}
          </bdi>
        </p>
      ) : null}
      <dl className="mt-4 grid min-w-0 gap-2 text-sm sm:grid-cols-2">
        <Detail label={copyText("Container")} value={details.container} />
        <Detail label={copyText("Video codec")} value={details.videoCodec} />
        <Detail label={copyText("Audio codec")} value={details.audioCodec} />
        <Detail
          label={copyText("Stored resolution")}
          value={resolution(details.width, details.height)}
        />
        <Detail
          label={copyText("Display resolution")}
          value={resolution(details.displayWidth, details.displayHeight)}
        />
        <Detail label={copyText("Rotation")} value={details.rotation} />
        <Detail
          label={copyText("Frame rate")}
          value={frameRate(details.frameRateNumerator, details.frameRateDenominator)}
        />
        <Detail
          label={copyText("Frame-rate mode")}
          value={details.frameRateMode && copyText(details.frameRateMode)}
        />
        {technical ? (
          <>
            <Detail
              label={copyText("Duration")}
              value={details.duration === null ? null : formatDuration(details.duration)}
            />
            <Detail label={copyText("File size")} value={null} />
          </>
        ) : (
          <Detail label={copyText("Duration (microseconds)")} value={details.duration} />
        )}
        <Detail label={copyText("Color space")} value={details.colorSpace} />
        <Detail label={copyText("Audio channels")} value={details.audioChannels} />
        <Detail label={copyText("Sample rate")} value={details.sampleRate} />
      </dl>
      <h3 className="mt-4 text-sm font-semibold">{copyText("Streams")}</h3>
      {details.streams === null || details.streams.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{copyText("Unavailable")}</p>
      ) : (
        <ul className="mt-2 min-w-0 space-y-2">
          {details.streams.map((stream, index) => (
            <li
              key={`${stream.codecType}-${index}`}
              className="overflow-anywhere text-sm text-muted"
            >
              {copyText(stream.codecType)}{" "}
              <bdi dir="auto" lang={stream.codecName ? "en" : undefined}>
                {copyText(shown(stream.codecName))}
              </bdi>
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
  const copyText = useMediaCopy();
  const detail = copyText(shown(value));
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className="overflow-anywhere text-paper">
        <bdi dir="auto" lang={contentLanguage(detail)}>
          {detail}
        </bdi>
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
