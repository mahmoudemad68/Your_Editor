"use client";

import { localizeCapabilityMessage } from "../editor/capability-copy";
import { localizeWorkspaceMessage, usePreferences } from "../i18n";
import { localizeMediaError } from "../proxy-error-copy";
import { contentLanguage } from "../text/content-language";
import { useMediaCopy } from "./copy";

import { Film } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AnalysisOverview, TranscriptSegmentView } from "../../contracts/analysis-port";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { LibraryItem, MediaPreview } from "../../media-library-contract";
import type { ApiResult, MediaDetails, ProjectRecord } from "../../project-contract";
import { formatDuration, libraryStatus } from "../media-library";
import { MediaDetailsPanel } from "../media-details";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { StatusBadge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { ErrorState, Skeleton } from "../ui/surfaces";
import { useFocusRecovery } from "../ui/use-focus-recovery";
import { useWorkspace } from "../workspace/workspace-provider";
import { useDerivationWatch, useLibraryInspection } from "./inspection";
import { awaitsDerivation, derivationStopped, mediaReadiness, readinessLabels } from "./readiness";
import { readSignal, useOwedRead, useSilenceFallback } from "./silence";
import { Waveform } from "./waveform";
import { displayText, displayTextOr } from "../text/display-text";
import { demoRemovedSampleMessage, useArabicMedia } from "./media-language";

type Detail = { details: MediaDetails; library: LibraryItem | undefined };

export function MediaDetail({
  project,
  mediaId,
  base,
}: {
  project: ProjectRecord;
  mediaId: string;
  base: string;
}) {
  const copyText = useMediaCopy();
  const workspace = useWorkspace();
  const arabic = useArabicMedia();
  const { language } = usePreferences();
  const demo = workspace.mode.kind === "demo";
  const [details, setDetails] = useState<ApiResult<Detail>>();
  const [analysis, setAnalysis] = useState<CapabilityOutcome<AnalysisOverview>>();
  const [refreshing, setRefreshing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const [removed, setRemoved] = useState(false);
  const [announcedRemoval, setAnnouncedRemoval] = useState(false);
  const [missing, setMissing] = useState(false);
  const dismissRemoval = useRef<HTMLButtonElement>(null);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const backToLibrary = useRef<HTMLAnchorElement>(null);
  const rememberFocus = useFocusRecovery(backToLibrary);
  const [mutating, setMutating] = useState(false);
  const active = useRef<AbortController | null>(null);
  const readAgain = useRef(false);
  const [rowOwed, rows] = useOwedRead();
  const statusRef = useRef<HTMLParagraphElement>(null);
  const mutation = useRef<AbortController | null>(null);
  const pendingMediaRefresh = useRef(false);
  const redirect = `${base}/media`;
  const refresh = useCallback(
    async (background = false) => {
      if (background && active.current) {
        // The active read may predate the change that asked for this one.
        readAgain.current = true;
        return;
      }
      readAgain.current = false;
      active.current?.abort();
      const request = new AbortController();
      active.current = request;
      const { signal } = request;
      const answered = rows.begin();
      if (!background) setRefreshing(true);
      try {
        const read = readSignal(signal);
        const [source, library] = await Promise.all([
          workspace.projects.getMediaDetails(project.id, mediaId, { signal: read }),
          workspace.media.listMedia(project.id, { signal: read }),
        ]);
        if (signal.aborted) return;
        // A missed background read keeps the page as it is, unless access has ended.
        const missed = source.ok ? !library.ok : ![401, 403, 404].includes(source.status);
        if (background && missed) return;
        if (!missed) answered();
        if (demo && !source.ok && source.status === 404) {
          // Keep the confirmation mounted until dismissal so its outcome can be read.
          rememberFocus();
          setMissing(true);
          setAnalysis(undefined);
          return;
        }
        setMissing(false);
        if (!source.ok || source.data.id !== mediaId || source.data.projectId !== project.id) {
          setDetails(
            source.ok
              ? { ok: false, status: 404, message: copyText("This source is unavailable.") }
              : {
                  ...source,
                  message: localizeWorkspaceMessage(
                    source.message,
                    language,
                    localizeMediaError(
                      source.message,
                      language,
                      copyText("Try loading this source again."),
                    ),
                  ),
                },
          );
          setAnalysis(undefined);
          return;
        }
        const item = library.ok ? library.data.find((entry) => entry.id === mediaId) : undefined;
        setDetails({ ok: true, data: { details: source.data, library: item } });
        if (source.data.validationStatus !== "validated") {
          setAnalysis(undefined);
          return;
        }
        const overview = await workspace.analysis.readOverview(project.id, mediaId, {
          signal: readSignal(signal),
        });
        if (!signal.aborted && (!background || overview.kind === "success")) setAnalysis(overview);
      } catch {
        if (!signal.aborted && !background)
          setDetails({ ok: false, status: 0, message: copyText("Try loading this source again.") });
      } finally {
        if (!signal.aborted) setRefreshing(false);
        if (active.current === request) {
          active.current = null;
          if (readAgain.current && !signal.aborted) void refresh(true);
        }
      }
    },
    [demo, workspace, project.id, mediaId, rememberFocus, language, copyText, rows],
  );

  const item = details?.ok ? details.data.library : undefined;
  const refreshSilent = useCallback(() => refresh(true), [refresh]);
  const refreshRecovered = useCallback(() => {
    // A row that still shows an earlier failure would not ask for another read by itself.
    rows.owe();
    void refresh(true);
  }, [refresh, rows]);
  const silence = useSilenceFallback(
    !demo && !missing && (rowOwed || (item !== undefined && libraryStatus(item) === "Processing")),
    refreshSilent,
  );

  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout>;
    let connection: object | null = {};
    const reconcile = () => {
      clearTimeout(timer);
      const current = connection;
      timer = setTimeout(
        () =>
          void refresh().then(() => {
            // Silence counts again once the read that follows a reconnect has ended.
            if (current && current === connection) silence.opened();
          }),
        200,
      );
    };
    silence.opened();
    const stop = workspace.jobEvents.subscribe(project.id, {
      reconcile() {
        connection = {};
        reconcile();
      },
      interrupted() {
        connection = null;
        // The reconnect reads the rows, so a follow-up that was still waiting is not needed.
        readAgain.current = false;
        silence.interrupted();
      },
      event(event) {
        if (event.kind !== "state" || !/^(media\.|analysis\.)/.test(event.jobType)) return;
        silence.news();
        reconcile();
      },
    });
    const stopMedia = workspace.demoMedia?.subscribe(() => {
      if (mutation.current) pendingMediaRefresh.current = true;
      else reconcile();
    });
    return () => {
      stopMedia?.();
      connection = null;
      clearTimeout(timer);
      stop();
      active.current?.abort();
      mutation.current?.abort();
      pendingMediaRefresh.current = false;
    };
  }, [workspace, project.id, refresh, silence]);

  const inspection = useLibraryInspection(
    project.id,
    demo ? undefined : workspace.jobs,
    workspace.jobEvents,
    refreshRecovered,
  );
  const observation =
    !missing &&
    details?.ok &&
    details.data.details.inspectionStatus !== "completed" &&
    details.data.details.validationStatus !== "rejected"
      ? `${mediaId}:${details.data.details.inspectionStatus}`
      : "";
  const { observeWindow } = inspection;
  useEffect(() => observeWindow(observation), [observeWindow, observation]);
  const job = inspection.jobs[mediaId];
  const derivation = useLibraryInspection(
    project.id,
    demo ? undefined : workspace.jobs,
    workspace.jobEvents,
    null,
    "media.derive",
  );
  // The preview flags come from the library read; without it nothing says that they are missing.
  const waiting = !demo && !missing && item?.kind === "video" && awaitsDerivation(item);
  useDerivationWatch(derivation, waiting ? [mediaId] : [], () => void refresh(true));
  const canEdit = project.role !== "viewer";

  // React tears down the modal's accessibility isolation before publishing the result.
  useEffect(() => setAnnouncedRemoval(removed && !confirm), [confirm, removed]);

  function setRemovalOpen(open: boolean) {
    setMessage("");
    setConfirm(open);
  }

  async function runAction(
    action: (signal: AbortSignal) => Promise<CapabilityOutcome<unknown>>,
    onSuccess: () => void,
    failureMessage?: string,
  ) {
    if (mutation.current) return;
    const request = new AbortController();
    mutation.current = request;
    setMutating(true);
    setMessage("");
    let error = "";
    try {
      const result = await action(request.signal);
      if (!request.signal.aborted && result.kind === "success") onSuccess();
      else if (!request.signal.aborted && result.kind !== "cancelled" && result.kind !== "success")
        error =
          failureMessage ??
          localizeCapabilityMessage(
            result.message,
            language,
            copyText("The request could not be completed."),
            result.kind === "unavailable" ? result.parameters : undefined,
          );
    } catch {
      if (!request.signal.aborted)
        error = failureMessage ?? copyText("The request could not be completed.");
    } finally {
      if (!request.signal.aborted && pendingMediaRefresh.current) {
        pendingMediaRefresh.current = false;
        await refresh();
      }
      mutation.current = null;
      if (!request.signal.aborted) {
        if (pendingMediaRefresh.current) {
          pendingMediaRefresh.current = false;
          void refresh();
        }
        setMessage(error);
        setMutating(false);
      }
    }
  }

  const notice = demo ? (announcedRemoval ? demoRemovedSampleMessage(arabic) : "") : undefined;
  if (missing && !confirm)
    return (
      <MediaDetailFeedback notice={notice}>
        <div className="grid gap-ui-8">
          {message && (
            <Banner
              role="alert"
              variant="error"
              title={
                <bdi dir="auto" lang={contentLanguage(copyText(message))}>
                  {copyText(message)}
                </bdi>
              }
            />
          )}
          <section className="grid justify-items-center gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-20 text-center">
            <h2 className="font-semibold">{copyText("This source is no longer in the library")}</h2>
            <Button asChild size="md">
              <a ref={backToLibrary} href={redirect}>
                {copyText("Back to media library")}
              </a>
            </Button>
          </section>
        </div>
      </MediaDetailFeedback>
    );
  if (!details)
    return (
      <MediaDetailFeedback notice={notice}>
        <div role="status">
          <span className="sr-only">{copyText("Loading source…")}</span>
          <Skeleton />
          <Skeleton kind="text-block" />
        </div>
      </MediaDetailFeedback>
    );
  if (!details.ok)
    return (
      <MediaDetailFeedback notice={notice}>
        <div role="alert">
          <ErrorState
            context="media"
            title={copyText("Source unavailable")}
            description={
              details.status === 403 || details.status === 404 ? (
                copyText("The source could not be opened.")
              ) : (
                <bdi dir="auto" lang={contentLanguage(copyText(details.message))}>
                  {displayText(copyText(details.message))}
                </bdi>
              )
            }
            action={
              <Button size="md" onClick={() => void refresh()}>
                {copyText("Retry")}
              </Button>
            }
          />
        </div>
      </MediaDetailFeedback>
    );
  const source = details.data.details;
  const filename = displayTextOr(source.displayFilename ?? "", copyText("Untitled media"));
  const prepared = {
    ...source,
    ...(item?.demoStage && { demoStage: item.demoStage }),
    previews: item?.previews ?? { proxy: false, poster: false, sprite: false },
  };
  const readiness = mediaReadiness(
    prepared,
    { inspection: job, derivation: derivation.jobs[mediaId] },
    demo,
  );
  const unprepared =
    readiness === "failed" && derivationStopped(prepared, derivation.jobs[mediaId]);
  const retryError = inspection.error ?? derivation.error;
  const rejected = source.validationStatus === "rejected";
  const inspectionReason = copyText(
    rejected
      ? displayTextOr(source.rejectionMessage ?? "", "This source did not pass validation.")
      : displayTextOr(source.inspectionError ?? "", "This source could not be inspected."),
  );
  const inspectionPending =
    readiness === "queued" ||
    readiness === "probing" ||
    (readiness === "processing" && source.inspectionStatus === "failed");
  const overview = analysis?.kind === "success" ? analysis.data : undefined;
  const transcript = overview?.transcript;
  const analysisRetry = workspace.analysis.availability.requestRetry;
  const demoMedia = workspace.demoMedia;

  return (
    <MediaDetailFeedback notice={notice}>
      <div className="grid min-w-0 gap-ui-16">
        <header className="flex flex-wrap items-center justify-between gap-ui-12">
          <div className="min-w-0">
            <Button size="sm" asChild variant="ghost">
              <a href={redirect}>{copyText("Back to media library")}</a>
            </Button>
            <h2 className="overflow-anywhere mt-ui-8 text-3xl font-semibold">
              <bdi dir="auto" lang={contentLanguage(filename)}>
                {filename}
              </bdi>
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-ui-8">
            <p ref={statusRef} tabIndex={-1} role="status">
              <StatusBadge
                status={
                  readiness === "queued" || readiness === "failed" || readiness === "ready"
                    ? readiness
                    : "processing"
                }
                label={readinessLabels[readiness][arabic ? 1 : 0]}
              />
            </p>
            {!demo &&
              canEdit &&
              readiness === "failed" &&
              job?.status === "Failed" &&
              source.validationStatus !== "rejected" && (
                <Button
                  size="md"
                  loading={inspection.retrying === mediaId}
                  onClick={() => {
                    statusRef.current?.focus();
                    void inspection.retry(mediaId);
                  }}
                >
                  {copyText("Retry inspection")}
                </Button>
              )}
            {!demo && unprepared && canEdit && (
              <Button
                size="md"
                loading={derivation.retrying === mediaId}
                onClick={() => {
                  statusRef.current?.focus();
                  void derivation.retry(mediaId);
                }}
              >
                {copyText("Retry preparation")}
              </Button>
            )}
          </div>
        </header>
        {(retryError || (message && !confirm)) && (
          <Banner
            role="alert"
            variant="error"
            title={
              <bdi dir="auto" lang={contentLanguage(copyText(retryError ?? message))}>
                {displayText(copyText(retryError ?? message))}
              </bdi>
            }
          />
        )}
        {unprepared && (
          <Banner
            variant="error"
            title={copyText("Preview preparation failed")}
            description={
              <>
                {copyText(
                  "The video passed its checks, but its preview and audio could not be prepared. Speech analysis may stay unavailable until this succeeds.",
                )}
                {!canEdit && (
                  <> {copyText("Ask the project owner or an editor to retry the preparation.")}</>
                )}
              </>
            }
          />
        )}
        {readiness === "failed" && !unprepared && (
          <Banner
            variant="error"
            title={rejected ? copyText("Source rejected") : copyText("Inspection failed")}
            description={
              <bdi dir="auto" lang={contentLanguage(inspectionReason)}>
                {inspectionReason}
              </bdi>
            }
          />
        )}
        <div className="grid min-w-0 items-start gap-ui-16 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 gap-ui-16">
            <SourcePreview
              projectId={project.id}
              mediaId={source.id}
              enabled={Boolean(item?.previews.proxy || item?.previews.poster)}
              transcript={transcript?.status === "completed" ? transcript : undefined}
            />
            <Waveform peaks={overview?.waveformPeaks} duration={source.duration} demo={demo} />
          </div>
          <div className="grid min-w-0 gap-ui-16">
            <MediaDetailsPanel
              details={source}
              inspectionPending={inspectionPending}
              refreshing={refreshing}
              onRefresh={() => void refresh()}
              technical
            />
            <section className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 className="font-semibold">{copyText("Analysis summary")}</h2>
              <p className="ui-body text-text-secondary" role="status">
                {transcript?.status === "completed" ? (
                  copyText("Language: {language}. {count} source-aligned cues.", {
                    language: transcript.language,
                    count: transcript.segments.length,
                  })
                ) : transcript?.status === "failed" ? (
                  <bdi dir="auto" lang={contentLanguage(copyText(transcript.reason))}>
                    {displayText(copyText(transcript.reason))}
                  </bdi>
                ) : transcript?.status === "pending" || readiness === "transcribing" ? (
                  copyText("Transcript pending.")
                ) : refreshing ? (
                  copyText("Loading analysis…")
                ) : (
                  copyText("Transcript unavailable.")
                )}
              </p>
              {transcript?.status === "completed" && transcript.languageRegions?.length ? (
                <p className="ui-caption text-text-secondary">
                  {copyText("Audio language evidence:")}{" "}
                  {Array.from(
                    new Set(transcript.languageRegions.map((region) => region.language)),
                  ).join(", ")}
                </p>
              ) : null}
              {transcript?.status === "completed" && transcript.segments.length > 0 && (
                <details>
                  <summary className="min-h-ui-36 cursor-pointer text-sm">
                    {copyText("Read transcript")}
                  </summary>
                  <ol className="max-h-64 space-y-ui-8 overflow-y-auto">
                    {transcript.segments.map((segment) => (
                      <li key={segment.id} className="ui-body">
                        <bdi dir="ltr" className="font-mono text-text-secondary">
                          {copyText(formatDuration(segment.startUs))}
                        </bdi>{" "}
                        <bdi dir="auto" lang={contentLanguage(segment.text)}>
                          {segment.text}
                        </bdi>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              {source.validationStatus === "validated" && (
                <div className="flex flex-wrap gap-ui-8">
                  <Button size="md" loading={refreshing} onClick={() => void refresh()}>
                    {copyText("Refresh analysis")}
                  </Button>
                  {canEdit && transcript?.status === "failed" && analysisRetry.available && (
                    <Button
                      size="md"
                      loading={mutating}
                      onClick={() =>
                        void runAction(
                          (signal) =>
                            workspace.analysis.requestRetry(project.id, mediaId, { signal }),
                          () => void refresh(),
                        )
                      }
                    >
                      {copyText("Retry analysis")}
                    </Button>
                  )}
                </div>
              )}
              {transcript?.status === "failed" && !analysisRetry.available && (
                <p className="ui-caption text-text-secondary">
                  {copyText("Analyzer retry is unavailable in the live workspace.")}
                </p>
              )}
            </section>
            <section className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 className="font-semibold">{copyText("Source removal")}</h2>
              {demoMedia ? (
                <Dialog
                  open={confirm}
                  onOpenChange={setRemovalOpen}
                  variant="destructive"
                  title={copyText("Remove sample source?")}
                  closeLabel={copyText("Close")}
                  restoreFocus={() => {
                    const focused = document.activeElement;
                    if (focused && focused !== document.body && focused !== removeTrigger.current)
                      return;
                    (backToLibrary.current ?? removeTrigger.current)?.focus({
                      preventScroll: true,
                    });
                  }}
                  description={
                    <>
                      {copyText("Remove ")}
                      <bdi dir="auto" lang={contentLanguage(filename)}>
                        {filename}
                      </bdi>
                      {copyText(" from this demo media library.")}
                    </>
                  }
                  trigger={
                    <Button ref={removeTrigger} className="w-fit" size="md" variant="danger">
                      {copyText("Remove source")}
                    </Button>
                  }
                >
                  {message && (
                    <Banner
                      role="alert"
                      variant="error"
                      title={
                        <bdi dir="auto" lang={contentLanguage(copyText(message))}>
                          {copyText(message)}
                        </bdi>
                      }
                    />
                  )}
                  <div className="flex flex-wrap gap-ui-8">
                    <Button ref={dismissRemoval} size="md" onClick={() => setRemovalOpen(false)}>
                      {mutating ? copyText("Close") : copyText("Cancel")}
                    </Button>
                    <Button
                      size="md"
                      variant="danger"
                      aria-disabled={mutating || missing || undefined}
                      onClick={() => {
                        if (mutation.current || missing) return;
                        dismissRemoval.current?.focus();
                        setRemoved(false);
                        void runAction(
                          (signal) => demoMedia.removeSample(project.id, mediaId, { signal }),
                          () => {
                            rememberFocus();
                            setMissing(true);
                            setRemoved(true);
                            setConfirm(false);
                          },
                          copyText("The sample source could not be removed."),
                        );
                      }}
                    >
                      {copyText("Remove sample source")}
                    </Button>
                  </div>
                </Dialog>
              ) : (
                <p className="ui-body text-text-secondary">
                  {copyText("Source removal is unavailable in the live workspace.")}
                </p>
              )}
            </section>
          </div>
        </div>
      </div>
    </MediaDetailFeedback>
  );
}

// Keep the status node mounted while the committed detail changes to its recovery view.
function MediaDetailFeedback({
  notice,
  children,
}: {
  notice: string | undefined;
  children: ReactNode;
}) {
  if (notice === undefined) return children;
  return (
    <div className="grid gap-ui-8">
      <p role="status" className={notice ? "ui-body text-text-secondary" : "sr-only"}>
        {notice}
      </p>
      {children}
    </div>
  );
}

function captionTime(microseconds: string) {
  const ms = BigInt(microseconds) / 1_000n;
  return (
    [ms / 3_600_000n, (ms / 60_000n) % 60n, (ms / 1_000n) % 60n]
      .map((value) => String(value).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1_000n).padStart(3, "0")
  );
}

function SourcePreview({
  projectId,
  mediaId,
  enabled,
  transcript,
}: {
  projectId: string;
  mediaId: string;
  enabled: boolean;
  transcript:
    { readonly language: string; readonly segments: readonly TranscriptSegmentView[] } | undefined;
}) {
  const copyText = useMediaCopy();
  const { media } = useWorkspace();
  const [preview, setPreview] = useState<MediaPreview>();
  const [broken, setBroken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revision, refresh] = useState(0);
  const [captions, setCaptions] = useState<string>();
  const segments = transcript?.segments;
  useEffect(() => {
    setCaptions(undefined);
    if (!segments?.length) return;
    const cues = segments.map((cue) => {
      const start = captionTime(cue.startUs);
      const end = captionTime(cue.endUs);
      const line = cue.text
        .replace(/[\r\n]+/g, " ")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return start < end ? `${start} --> ${end}\n${line}\n\n` : "";
    });
    const url = URL.createObjectURL(new Blob(["WEBVTT\n\n", ...cues], { type: "text/vtt" }));
    setCaptions(url);
    return () => URL.revokeObjectURL(url);
  }, [segments]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setBroken(false);
    void media
      .getMediaPreview(projectId, mediaId, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) setPreview(result.data);
        else {
          setPreview(undefined);
          setBroken(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setBroken(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [enabled, media, mediaId, projectId, revision]);
  const video = preview?.proxy.url;
  const poster = preview?.poster.url;
  return (
    <section className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-16">
      <h2 className="font-semibold">{copyText("Source video")}</h2>
      {enabled && !broken && (video || poster) ? (
        video ? (
          <video
            key={revision}
            aria-label={copyText("Source video preview")}
            className="aspect-video w-full rounded-6 bg-surface-sunken"
            preload="metadata"
            playsInline
            controls
            src={video}
            poster={poster ?? undefined}
            onError={() => setBroken(true)}
          >
            {captions && (
              <track
                kind="captions"
                label={copyText("Source captions")}
                srcLang={transcript?.language}
                src={captions}
              />
            )}
          </video>
        ) : (
          // The poster URL is private and must go directly to object storage.
          <img
            className="aspect-video w-full rounded-6 bg-surface-sunken object-contain"
            alt={copyText("Source thumbnail")}
            src={poster!}
            onError={() => setBroken(true)}
          />
        )
      ) : (
        <div className="grid aspect-video place-content-center justify-items-center gap-ui-8 rounded-6 bg-surface-sunken p-ui-12 text-center text-text-secondary">
          <Film aria-hidden="true" />
          <p role="status" className="ui-body">
            {loading
              ? copyText("Loading source preview…")
              : copyText("Source preview unavailable.")}
          </p>
        </div>
      )}
      {enabled && (
        <Button
          className="w-fit"
          size="md"
          loading={loading}
          onClick={() => refresh((value) => value + 1)}
        >
          {copyText("Refresh source preview")}
        </Button>
      )}
    </section>
  );
}
