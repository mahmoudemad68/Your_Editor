"use client";

import { Download, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ExportsPort } from "../../contracts/exports-port";
import type { EditorTimeline } from "../../editor-contract";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { exportCopy, type ExportLocale } from "./export-copy";
import { savedDuration, type DemoExportSettings, type ExportMode } from "./export-model";

type ReceiptLink =
  | { kind: "live"; download: string; preview: string; deadline: number }
  | { kind: "demo"; download: string; sidecar?: { url: string; format: "srt" | "vtt" } };

export function ExportReceipt({
  projectId,
  jobId,
  mode,
  exports,
  locale,
  timeline,
  demoCaptions,
  autoOpen = false,
}: {
  projectId: string;
  jobId: string;
  mode: ExportMode;
  exports: ExportsPort;
  locale: ExportLocale;
  timeline?: EditorTimeline;
  demoCaptions?: DemoExportSettings["captions"];
  /** Request the output links on mount instead of waiting for the button. */
  autoOpen?: boolean;
}) {
  const copy = exportCopy(locale);
  const demo = mode === "demo";
  const [link, setLink] = useState<ReceiptLink | null>(null);
  const [expired, setExpired] = useState(false);
  const [requested, setRequested] = useState("");
  const [error, setError] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const request = useRef<AbortController | null>(null);

  const openOnMount = useRef(autoOpen ? open : null);
  useEffect(() => {
    void openOnMount.current?.();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);
  useEffect(() => {
    if (link?.kind !== "live") return;
    const timer = setTimeout(
      () => {
        setExpired(true);
        setLink(null);
      },
      Math.max(0, link.deadline - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [link]);

  async function open() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const started = performance.now();
    setWaiting(true);
    setError(false);
    setRequested("");
    try {
      const result = await exports.readResult(projectId, jobId, { signal });
      if (signal.aborted) return;
      if (!demo && result.kind === "success" && result.data.kind === "signed-output") {
        const { expiresInSeconds, downloadUrl, previewUrl } = result.data;
        const deadline = started + expiresInSeconds * 1000;
        if (Number.isFinite(deadline) && deadline > performance.now()) {
          setLink({ kind: "live", download: downloadUrl, preview: previewUrl, deadline });
          setExpired(false);
          return;
        }
        setLink(null);
        setExpired(true);
      } else if (demo && result.kind === "success" && result.data.kind === "demo-sample") {
        const root = `/demo/projects/${projectId}/renders/sample`;
        const sidecar = demoCaptions?.endsWith("srt")
          ? "srt"
          : demoCaptions?.endsWith("vtt")
            ? "vtt"
            : undefined;
        const inline = demoCaptions?.startsWith("burn") ?? true;
        setLink({
          kind: "demo",
          download: result.data.sampleUrl ?? `${root}/${inline ? "captioned" : "clean"}`,
          ...(sidecar ? { sidecar: { url: `${root}/${sidecar}`, format: sidecar } } : {}),
        });
        return;
      } else {
        setLink(null);
      }
      setError(true);
    } catch {
      if (!signal.aborted) {
        setLink(null);
        setError(true);
      }
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setWaiting(false);
      }
    }
  }

  const duration = timeline && savedDuration(timeline.timeline.composition.durationUs);

  return (
    <div className="grid min-w-0 gap-ui-16 border-bs border-line pt-ui-16">
      <p className="ui-body">{demo ? copy.sampleOutput : copy.completedOutput}</p>
      <div className="flex flex-wrap gap-ui-8">
        {link && (
          <Button
            asChild
            size="lg"
            variant="primary"
            className="w-full sm:w-auto"
            onClick={(event) => {
              if (link.kind === "live" && link.deadline <= performance.now()) {
                event.preventDefault();
                setExpired(true);
                setLink(null);
                return;
              }
              setRequested(demo ? copy.demoDownload : copy.liveDownload);
            }}
          >
            <a href={link.download} download="export.mp4" rel="noreferrer">
              <Download size={16} aria-hidden="true" />
              {demo ? copy.downloadSample : copy.download}
            </a>
          </Button>
        )}
        {demo && link?.kind === "demo" && link.sidecar && (
          <Button asChild size="lg" onClick={() => setRequested(copy.demoDownload)}>
            <a href={link.sidecar.url} download>
              {link.sidecar.format === "srt" ? copy.downloadSrt : copy.downloadVtt}
            </a>
          </Button>
        )}
        {(!demo || !link) && (
          <Button
            size="lg"
            variant={link ? "secondary" : "primary"}
            icon={<RefreshCw size={16} />}
            loading={waiting}
            onClick={() => void open()}
          >
            {expired || link ? copy.refresh : copy.openExport}
          </Button>
        )}
      </div>
      <p role="status" className="ui-body text-status-success-text empty:hidden">
        {requested}
      </p>
      {expired && <Banner title={copy.linkExpired} variant="warning" role="status" />}
      {error && <Banner title={copy.downloadError} variant="error" role="alert" />}
      {!demo && <p className="ui-caption text-text-secondary">{copy.shortLived}</p>}
      {link?.kind === "live" && (
        <video
          aria-label={copy.preview}
          className="max-h-80 w-full rounded-8 bg-black"
          controls
          playsInline
          preload="metadata"
          src={link.preview}
        />
      )}
      <details className="rounded-8 border border-line p-ui-12">
        <summary className="ui-label min-h-ui-28 cursor-pointer">{copy.receipt}</summary>
        {!demo && <p className="ui-body my-ui-8 text-text-secondary">{copy.captionDetails}</p>}
        <dl className="ui-body grid gap-ui-8 break-words">
          {!demo && timeline && (
            <div className="flex flex-wrap justify-between gap-ui-8">
              <dt>{copy.timeline}</dt>
              <dd>
                <bdi>
                  {timeline.stateSha256.slice(0, 8)}…{timeline.stateSha256.slice(-4)}
                </bdi>
              </dd>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-ui-8">
            <dt>{copy.container}</dt>
            <dd>MP4</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-ui-8">
            <dt>{copy.videoCodec}</dt>
            <dd>
              <bdi>H.264</bdi>
            </dd>
          </div>
          {demo && (
            <div className="flex flex-wrap justify-between gap-ui-8">
              <dt>{copy.audioCodec}</dt>
              <dd>
                <bdi>AAC</bdi>
              </dd>
            </div>
          )}
          {!demo && duration && (
            <div className="flex flex-wrap justify-between gap-ui-8">
              <dt>{copy.duration}</dt>
              <dd>
                <bdi>{duration}</bdi>
              </dd>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-ui-8">
            <dt>{copy.validation}</dt>
            <dd className="text-text-secondary">
              {demo ? copy.sampleValidation : copy.unavailableValidation}
            </dd>
          </div>
        </dl>
      </details>
    </div>
  );
}
