"use client";

import { contentLanguage } from "./text/content-language";
import { localizeWorkspaceMessage, usePreferences } from "./i18n";
import { useMediaCopy } from "./media/copy";
import { Film, LayoutGrid, List } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  LibraryItem,
  MediaLibraryApi,
  MediaPreview,
  SpriteLayout,
} from "../media-library-contract";
import type { JobEventStream, MediaJobApi } from "../job-contract";
import { projectJobEvents } from "./job-event-stream";
import { browserMediaLibraryApi } from "./media-library-api";
import { displayText, displayTextOr, isolateText } from "./text/display-text";
import { Button } from "./ui/button";
import { MediaAnalysisPanel } from "./media-analysis";
import { StatusBadge } from "./ui/badge";
import { SearchField, Select } from "./ui/fields";
import { SegmentedControl } from "./ui/tabs";
import { EmptyState, ErrorState, Skeleton } from "./ui/surfaces";
import { demoAddSampleVideoLabel } from "./media/media-language";
import { useDerivationWatch, useLibraryInspection } from "./media/inspection";
import { MediaRequestQueue } from "./media/request-queue";
import { readSignal, useOwedRead, useSilenceFallback } from "./media/silence";
import {
  awaitsDerivation,
  derivationStopped,
  mediaReadiness,
  readinessLabels,
  type MediaReadiness,
} from "./media/readiness";

const PAGE_SIZE = 24;

export function formatDuration(duration: string | null): string {
  if (duration === null || !/^[0-9]+$/.test(duration)) return "Duration unavailable";
  const seconds = BigInt(duration) / 1_000_000n;
  return `${seconds / 60n}:${(seconds % 60n).toString().padStart(2, "0")}`;
}

export function libraryStatus(item: LibraryItem): "Failed" | "Processing" | "Ready" {
  if (item.validationStatus === "rejected" || item.inspectionStatus === "failed") return "Failed";
  return item.inspectionStatus === "completed" &&
    item.validationStatus === "validated" &&
    item.previews.proxy &&
    item.previews.poster &&
    item.previews.sprite
    ? "Ready"
    : "Processing";
}

export function spriteFrame(normalizedX: number, layout: SpriteLayout) {
  const count = layout.timestampsUs.length;
  const index = Math.min(count - 1, Math.floor(Math.max(0, Math.min(1, normalizedX)) * count));
  return { index, column: index % layout.columns, row: Math.floor(index / layout.columns) };
}

/**
 * Durable snapshot on mount/upload/reconnect/Job state changes, and after Job event silence
 * while a source is still processing. One shared Project SSE.
 */
type MediaLibraryProps = {
  projectId: string;
  refreshToken?: number;
  api?: MediaLibraryApi;
  stream?: JobEventStream;
  dedicated?: boolean;
  legacyActions?: boolean;
  demo?: boolean;
  jobApi?: MediaJobApi;
  canRetry?: boolean;
};

export function MediaLibrary(props: MediaLibraryProps) {
  const scope = JSON.stringify([props.projectId, props.dedicated ?? false, props.demo ?? false]);
  return <ProjectMediaLibrary key={scope} {...props} />;
}

function ProjectMediaLibrary({
  projectId,
  refreshToken = 0,
  api = browserMediaLibraryApi,
  stream = projectJobEvents,
  dedicated = false,
  legacyActions = !dedicated,
  demo = false,
  jobApi,
  canRetry = false,
}: MediaLibraryProps) {
  const copyText = useMediaCopy();
  const [items, setItems] = useState<readonly LibraryItem[] | null>(null);
  const { language } = usePreferences();
  const arabic = language === "ar";
  const emptyDescription = demo
    ? copyText("Choose “{action}” to get started.", { action: demoAddSampleVideoLabel(arabic) })
    : copyText("No media yet. Upload a video to get started.");
  const [layout, setLayout] = useState("grid");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(0);
  const [previewQueue] = useState(() => new MediaRequestQueue(4));
  const resultsRef = useRef<HTMLUListElement>(null);
  const statusCoverageId = useId();
  const statusFilterRef = useRef<HTMLSelectElement>(null);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const readAgain = useRef(false);
  const missedReads = useRef(0);
  const [rowsOwed, rows] = useOwedRead();
  const load = useCallback(
    async (background = false) => {
      if (background && requestRef.current) {
        // The active read may predate the change that asked for this one.
        readAgain.current = true;
        return;
      }
      readAgain.current = false;
      requestRef.current?.abort();
      const request = new AbortController();
      requestRef.current = request;
      const answered = rows.begin();
      const fail = (message: string) => {
        // One missed background read changes nothing for the reader; the next one follows.
        if (background && ++missedReads.current < 2) return;
        setError(message);
      };
      try {
        const result = await api.listMedia(projectId, { signal: readSignal(request.signal) });
        if (request.signal.aborted) return;
        if (result.ok) {
          missedReads.current = 0;
          answered();
          setItems(result.data);
          setError(null);
        } else {
          const message = localizeWorkspaceMessage(result.message, language);
          if ([401, 403, 404].includes(result.status)) {
            answered();
            setItems(null);
            setError(message);
          } else fail(message);
        }
      } catch {
        if (!request.signal.aborted) fail(copyText("The media library could not be reached."));
      } finally {
        if (requestRef.current === request) {
          requestRef.current = null;
          if (readAgain.current && !request.signal.aborted) void load(true);
        }
      }
    },
    [api, projectId, language, copyText, rows],
  );
  const loadSilent = useCallback(() => load(true), [load]);
  const loadRecovered = useCallback(() => {
    // A row that still shows an earlier failure would not ask for another read by itself.
    rows.owe();
    void load(true);
  }, [load, rows]);
  const silence = useSilenceFallback(
    !demo && (rowsOwed || Boolean(items?.some((item) => libraryStatus(item) === "Processing"))),
    loadSilent,
  );
  useEffect(() => {
    setItems(null);
    void load();
    return () => requestRef.current?.abort();
  }, [load]);
  useEffect(() => {
    if (refreshToken > 0) void load();
  }, [refreshToken, load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connection: object | null = {};
    const reconcile = () => {
      clearTimeout(timer);
      const current = connection;
      timer = setTimeout(
        () =>
          void load().then(() => {
            // Silence counts again once the read that follows a reconnect has ended.
            if (current && current === connection) silence.opened();
          }),
        200,
      );
    };
    silence.opened();
    const stop = stream.subscribe(projectId, {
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
      event: (event) => {
        if (event.kind !== "state" || !["media.inspect", "media.derive"].includes(event.jobType))
          return;
        silence.news();
        if (["Completed", "Failed", "Cancelled"].includes(event.status)) reconcile();
      },
    });
    return () => {
      connection = null;
      clearTimeout(timer);
      stop();
    };
  }, [stream, projectId, load, silence]);
  const {
    jobs,
    sampledIds,
    observeWindow,
    refreshWindow,
    retry,
    retrying,
    error: inspectionError,
  } = useLibraryInspection(projectId, jobApi, stream, loadRecovered);
  const derivation = useLibraryInspection(projectId, jobApi, stream, null, "media.derive");
  const { jobs: derivations, sampledIds: sampledDerivations } = derivation;
  const readinessOf = useCallback(
    (item: LibraryItem) =>
      mediaReadiness(item, { inspection: jobs[item.id], derivation: derivations[item.id] }, demo),
    [demo, derivations, jobs],
  );
  const lastStatuses = useRef(new Map<string, { label: string; sampled: boolean }>());
  const pendingChanges = useRef(
    new Map<string, { id: string; name: string | null; label: string }>(),
  );
  const announcementTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [changes, setChanges] = useState<
    readonly { id: string; name: string | null; label: string }[]
  >([]);
  useEffect(() => () => clearTimeout(announcementTimer.current), []);
  useEffect(() => {
    if (!items) return;
    const previous = lastStatuses.current;
    const statuses = new Map<string, { label: string; sampled: boolean }>();
    let changed = false;
    for (const item of items) {
      const readiness = dedicated ? readinessOf(item) : undefined;
      const label = readiness ?? libraryStatus(item);
      const sampled = Boolean(
        readiness && (sampledIds.has(item.id) || sampledDerivations.has(item.id)),
      );
      const old = previous.get(item.id);
      statuses.set(item.id, { label, sampled });
      // The durable row can precede its first job response, including after paging or filtering.
      if (!old || old.label === label || (!old.sampled && sampled)) continue;
      changed = true;
      pendingChanges.current.set(item.id, {
        id: item.id,
        name: item.displayFilename,
        label: readiness ? readinessLabels[readiness][arabic ? 1 : 0] : copyText(label),
      });
    }
    lastStatuses.current = statuses;
    if (changed && announcementTimer.current === undefined) {
      announcementTimer.current = setTimeout(() => {
        announcementTimer.current = undefined;
        setChanges([...pendingChanges.current.values()]);
        pendingChanges.current.clear();
      }, 100);
    }
  }, [arabic, copyText, dedicated, items, readinessOf, sampledDerivations, sampledIds]);
  const base = `${demo ? "/demo" : ""}/projects/${encodeURIComponent(projectId)}`;
  const visible = items?.filter((item) => {
    const matches = (item.displayFilename ?? "")
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase());
    return (
      matches &&
      (kind === "all" || item.kind === kind) &&
      (filter === "all" || readinessOf(item) === filter)
    );
  });
  if (dedicated && visible) {
    visible.sort((a, b) =>
      sort === "name"
        ? (a.displayFilename ?? "").localeCompare(b.displayFilename ?? "")
        : Number(b.createdAt) - Number(a.createdAt),
    );
  }
  const pages = Math.max(1, Math.ceil((visible?.length ?? 0) / PAGE_SIZE));
  const pageIndex = Math.min(page, pages - 1);
  const windowItems = visible?.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE);
  const inspectionKey = (windowItems ?? [])
    .filter((item) => item.inspectionStatus !== "completed" && item.validationStatus !== "rejected")
    .map((item) => `${item.id}:${item.inspectionStatus}`)
    .sort()
    .join(",");
  useEffect(() => observeWindow(inspectionKey), [observeWindow, inspectionKey]);
  useDerivationWatch(
    derivation,
    (jobApi ? (windowItems ?? []) : [])
      .filter((item) => item.kind === "video" && awaitsDerivation(item))
      .map((item) => item.id),
    () => void load(true),
  );
  const retryError = inspectionError ?? derivation.error;

  function changePage(value: number) {
    setPage(value);
    resultsRef.current?.focus();
  }
  return (
    <section
      className={dedicated ? "min-w-0" : "mt-8 min-w-0"}
      aria-label={copyText("Media Library")}
    >
      <div
        role="status"
        aria-atomic="true"
        aria-label={copyText("Media status updates")}
        className="sr-only"
      >
        {changes.map(({ id, name, label }) => (
          <div key={id}>
            <bdi dir="auto" lang={contentLanguage(name ?? "")}>
              {displayTextOr(name ?? "", copyText("Untitled media"))}
            </bdi>
            : {label}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-ui-8">
        {dedicated ? (
          <p className="ui-label text-text-secondary">
            {items &&
              visible &&
              (arabic
                ? copyText("{visible} files", { visible: visible.length.toLocaleString("ar") })
                : copyText("{visible} of {total} files", {
                    visible: visible.length,
                    total: items.length,
                  }))}
          </p>
        ) : (
          <h2 className="text-lg font-semibold">{copyText("Media Library")}</h2>
        )}
        <div className="flex flex-wrap gap-ui-8">
          {!dedicated && (
            <>
              <Button size="md" asChild>
                <a href={`${base}/media`}>{copyText("Open media library")}</a>
              </Button>
              <Button size="md" asChild>
                <a href={`${base}/runs`}>{copyText("AI runs")}</a>
              </Button>
            </>
          )}
          <Button
            size="md"
            variant="ghost"
            onClick={() => {
              void load();
              refreshWindow();
              derivation.refreshWindow();
            }}
          >
            {copyText("Refresh library")}
          </Button>
        </div>
      </div>
      {dedicated && (
        <div className="mt-ui-12 flex flex-wrap items-end gap-ui-12">
          <div className="min-w-0 flex-1 basis-48">
            <SearchField
              label={copyText("Search media")}
              placeholder={copyText("Find a video")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
          </div>
          <Select
            label={copyText("Status")}
            ref={statusFilterRef}
            aria-describedby={demo ? undefined : statusCoverageId}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">{copyText("All statuses")}</option>
            {Object.entries(readinessLabels).map(([value, labels]) => (
              <option key={value} value={value}>
                {labels[arabic ? 1 : 0]}
              </option>
            ))}
          </Select>
          <Select
            label={copyText("Type")}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">{copyText("All types")}</option>
            <option value="video">{copyText("Video")}</option>
            <option value="audio">{copyText("Audio")}</option>
            <option value="image">{copyText("Image")}</option>
          </Select>
          <Select
            label={copyText("Sort")}
            value={sort}
            onChange={(event) => {
              setSort(event.target.value);
              setPage(0);
            }}
          >
            <option value="newest">{copyText("Newest first")}</option>
            <option value="name">{copyText("Filename")}</option>
          </Select>
          <SegmentedControl
            label={copyText("Media layout")}
            value={layout}
            onValueChange={setLayout}
            options={[
              {
                value: "grid",
                label: (
                  <span className="flex items-center gap-ui-4">
                    <LayoutGrid size={16} aria-hidden="true" />
                    {copyText("Grid")}
                  </span>
                ),
              },
              {
                value: "list",
                label: (
                  <span className="flex items-center gap-ui-4">
                    <List size={16} aria-hidden="true" />
                    {copyText("List")}
                  </span>
                ),
              },
            ]}
          />
          {!demo && (
            <p id={statusCoverageId} className="ui-caption basis-full text-text-secondary">
              {copyText(
                "Live inspection statuses reflect pages you’ve opened. Choose All statuses to browse the remaining files.",
              )}
            </p>
          )}
        </div>
      )}
      {error && (
        <div className="mt-ui-16" role="alert">
          <ErrorState
            context="media"
            title={copyText("Media could not be loaded")}
            description={
              <bdi dir="auto" lang={language}>
                {error}
              </bdi>
            }
            action={
              <Button size="md" onClick={() => void load()}>
                {copyText("Retry")}
              </Button>
            }
          />
        </div>
      )}
      {retryError && (
        <p role="alert" className="mt-ui-12 text-status-danger-text">
          <bdi dir="auto" lang={contentLanguage(copyText(retryError))}>
            {copyText(retryError)}
          </bdi>
        </p>
      )}
      {items === null && !error && (
        <div className="mt-ui-16 grid gap-ui-12 sm:grid-cols-2" role="status">
          <span className="sr-only">{copyText("Loading media…")}</span>
          <Skeleton />
          <Skeleton />
        </div>
      )}
      {visible?.length === 0 && (
        <EmptyState
          className="mt-ui-16"
          context={items?.length ? "search" : "media"}
          title={items?.length ? copyText("No matching media") : copyText("No source videos")}
          description={
            items?.length ? copyText("Change the search or status filter.") : emptyDescription
          }
        />
      )}
      {windowItems && windowItems.length > 0 && (
        <ul
          ref={resultsRef}
          tabIndex={-1}
          aria-label={copyText("Source files")}
          className={
            layout === "list"
              ? "mt-ui-16 grid min-w-0 gap-ui-8"
              : dedicated
                ? "mt-ui-16 grid min-w-0 grid-cols-2 gap-ui-12 lg:grid-cols-3"
                : "mt-4 grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          }
        >
          {windowItems.map((item) => {
            const readiness = dedicated ? readinessOf(item) : undefined;
            const unprepared =
              readiness === "failed" && derivationStopped(item, derivations[item.id]);
            const retryInspection =
              canRetry &&
              readiness === "failed" &&
              jobs[item.id]?.status === "Failed" &&
              item.validationStatus !== "rejected";
            return (
              <li className="min-w-0" key={item.id}>
                <MediaCard
                  projectId={projectId}
                  item={item}
                  api={api}
                  previewQueue={previewQueue}
                  detailsHref={`${base}/media/${encodeURIComponent(item.id)}`}
                  editorHref={`${base}/editor?media=${encodeURIComponent(item.id)}`}
                  list={layout === "list"}
                  compact={dedicated}
                  legacyActions={legacyActions}
                  readiness={readiness}
                  unprepared={unprepared}
                  retrying={retrying === item.id || derivation.retrying === item.id}
                  retryFocus={filter === "failed" ? statusFilterRef : undefined}
                  onRetry={
                    unprepared
                      ? canRetry
                        ? () => void derivation.retry(item.id)
                        : undefined
                      : retryInspection
                        ? () => void retry(item.id)
                        : undefined
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && (
        <nav
          aria-label={copyText("Media pages")}
          className="mt-ui-16 flex flex-wrap items-center gap-ui-12"
        >
          <Button size="md" disabled={pageIndex === 0} onClick={() => changePage(pageIndex - 1)}>
            {copyText("Previous")}
          </Button>
          <p role="status" className="ui-label text-text-secondary">
            {copyText("Page {page} of {pages}", { page: pageIndex + 1, pages })}
          </p>
          <Button
            size="md"
            disabled={pageIndex === pages - 1}
            onClick={() => changePage(pageIndex + 1)}
          >
            {copyText("Next")}
          </Button>
        </nav>
      )}
    </section>
  );
}

export function MediaCard({
  projectId,
  item,
  api,
  detailsHref,
  editorHref,
  previewQueue,
  list = false,
  compact = false,
  legacyActions = !compact,
  readiness,
  unprepared = false,
  retrying,
  retryFocus,
  onRetry,
}: {
  projectId: string;
  item: LibraryItem;
  api: MediaLibraryApi;
  detailsHref?: string;
  previewQueue?: MediaRequestQueue;
  editorHref?: string;
  list?: boolean;
  compact?: boolean;
  legacyActions?: boolean;
  readiness?: MediaReadiness | undefined;
  /** The video is fine, but its previews and speech audio could not be made. */
  unprepared?: boolean;
  retrying?: boolean;
  retryFocus?: React.RefObject<HTMLElement | null> | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const copyText = useMediaCopy();
  const { language } = usePreferences();
  const arabic = language === "ar";
  const status = libraryStatus(item);
  const filenameId = useId();
  const filename = displayTextOr(item.displayFilename ?? "", copyText("Untitled media"));
  const previewTarget = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [preview, setPreview] = useState<MediaPreview | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [spriteRequested, setSpriteRequested] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [spriteFailed, setSpriteFailed] = useState(false);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playerVersion, setPlayerVersion] = useState(0);
  const expiresAt = useRef(0);
  const requestRef = useRef<AbortController | null>(null);
  const imageRetry = useRef(false);
  const playerRetry = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playback = useRef({ time: 0, playing: false });
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    const { signal } = request;
    const read = () => api.getMediaPreview(projectId, item.id, { signal });
    const result = await (previewQueue ? previewQueue.run(signal, read) : read()).catch(() => null);
    if (!mounted.current || signal.aborted) return false;
    setLoading(false);
    if (!result?.ok) {
      setError(
        localizeWorkspaceMessage(
          result?.message ?? "",
          language,
          copyText("The preview could not be loaded."),
        ),
      );
      return false;
    }
    setPreview(result.data);
    expiresAt.current = Date.now() + Math.max(0, result.data.expiresInSeconds - 30) * 1000;
    setPosterFailed(false);
    setSpriteFailed(false);
    setError(null);
    return result.data.proxy.available;
  }, [api, projectId, item.id, previewQueue, language, copyText]);
  useEffect(() => {
    mounted.current = true;
    let observer: IntersectionObserver | undefined;
    const target = previewTarget.current;
    if (status !== "Ready") {
      setPreview(null);
      setPlayerOpen(false);
      setLoading(false);
    } else if (!previewQueue || typeof IntersectionObserver === "undefined" || !target) {
      void refresh();
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer?.disconnect();
          if (!requestRef.current) void refresh();
        },
        { rootMargin: "160px" },
      );
      observer.observe(target);
    }
    return () => {
      observer?.disconnect();
      mounted.current = false;
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [status, refresh, previewQueue]);
  async function openPlayer() {
    setPlayerOpen(false);
    playerRetry.current = false;
    playback.current = { time: 0, playing: false };
    if (await refresh()) {
      setPlayerVersion((n) => n + 1);
      setPlayerOpen(true);
    }
  }
  async function retryPlayer() {
    if (playerRetry.current) {
      setError(copyText("Playback could not load. Refresh previews to try again."));
      return;
    }
    playerRetry.current = true;
    playback.current = {
      time: videoRef.current?.currentTime ?? 0,
      playing: !(videoRef.current?.paused ?? true),
    };
    if (await refresh()) setPlayerVersion((n) => n + 1);
  }
  function imageError(kind: "poster" | "sprite") {
    if (kind === "poster") setPosterFailed(true);
    else setSpriteFailed(true);
    if (!imageRetry.current) {
      imageRetry.current = true;
      void refresh();
    }
  }
  const layout = preview?.sprite.layout;
  const frame = layout && hover !== null ? spriteFrame(hover, layout) : null;
  const inspectionFailed =
    item.inspectionStatus === "failed" && (readiness === undefined || readiness === "failed");
  const reason =
    item.validationStatus === "rejected"
      ? copyText(item.rejectionMessage ?? "Media was rejected.")
      : inspectionFailed
        ? copyText(item.inspectionError ? "Inspection failed" : "Inspection failed.")
        : unprepared
          ? copyText("The preview and audio for this video could not be prepared.")
          : null;
  const inspectionDetail =
    inspectionFailed && item.validationStatus !== "rejected" ? item.inspectionError : null;
  return (
    <article
      className={`min-w-0 overflow-hidden rounded-8 border border-border-default bg-surface ${list ? "grid grid-cols-[minmax(0,5rem)_1fr] items-start sm:grid-cols-[minmax(0,8rem)_1fr]" : ""}`}
      aria-labelledby={filenameId}
      data-library-media-id={item.id}
    >
      <button
        type="button"
        ref={previewTarget}
        disabled={status !== "Ready"}
        aria-busy={loading || undefined}
        aria-label={
          arabic
            ? undefined
            : copyText("Play proxy for {filename}", { filename: isolateText(filename) })
        }
        aria-labelledby={arabic ? `${filenameId}-play ${filenameId}` : undefined}
        className={`relative block w-full overflow-hidden bg-surface-sunken text-text-secondary focus-visible:outline-offset-[-3px] disabled:cursor-default ${compact && !list ? "aspect-[2.9]" : "aspect-video"}`}
        onClick={() => void openPlayer()}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch" && status === "Ready") {
            setSpriteRequested(true);
            if (!loading && Date.now() >= expiresAt.current) void refresh();
          }
        }}
        onPointerMove={(event) => {
          if (event.pointerType === "touch" || status !== "Ready") return;
          setSpriteRequested(true);
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width > 0)
            setHover(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {preview?.poster.url && !posterFailed ? (
          // Real private US-128 JPEG; direct object GET, never a Next image proxy.
          <img
            className={`absolute inset-0 h-full w-full ${compact && !list ? "object-cover" : "object-contain"}`}
            src={preview.poster.url}
            alt={`${copyText("Thumbnail for")} ${isolateText(filename)}`}
            loading="lazy"
            decoding="async"
            onError={() => imageError("poster")}
          />
        ) : compact ? (
          <Film aria-hidden="true" size={24} className="mx-auto" />
        ) : (
          <span className="text-sm text-muted">
            {status === "Processing"
              ? copyText("Preparing preview…")
              : status === "Failed"
                ? copyText("Preview unavailable")
                : copyText("Thumbnail unavailable")}
          </span>
        )}
        {spriteRequested && preview?.sprite.url && layout && !spriteFailed ? (
          // One sheet stays mounted; pointer movement only changes the displayed cell.
          <img
            alt=""
            aria-hidden="true"
            src={preview.sprite.url}
            onError={() => imageError("sprite")}
            data-sprite-sample={frame?.index}
            className="pointer-events-none absolute max-w-none"
            style={{
              display: frame ? "block" : "none",
              width: `${layout.columns * 100}%`,
              height: `${layout.rows * 100}%`,
              left: `${-(frame?.column ?? 0) * 100}%`,
              top: `${-(frame?.row ?? 0) * 100}%`,
            }}
          />
        ) : null}
        {(!compact || item.duration !== null) && (
          <bdi
            dir="ltr"
            className="absolute end-2 bottom-2 rounded-4 bg-surface-sunken px-ui-4 py-0.5 font-mono text-xs text-text-primary"
          >
            {copyText(formatDuration(item.duration))}
          </bdi>
        )}
      </button>
      <div className="min-w-0 p-ui-12">
        {arabic && (
          <span id={`${filenameId}-play`} className="sr-only">
            {copyText("Play proxy for")}
          </span>
        )}
        <h3 className="overflow-anywhere text-sm font-medium">
          {detailsHref ? (
            <a
              href={detailsHref}
              className="inline-flex min-h-ui-28 items-center underline-offset-4 hover:underline"
            >
              <bdi id={filenameId} dir="auto" lang={contentLanguage(filename)}>
                {filename}
              </bdi>
            </a>
          ) : (
            <bdi id={filenameId} dir="auto" lang={contentLanguage(filename)}>
              {filename}
            </bdi>
          )}
        </h3>
        {status === "Ready" && legacyActions ? (
          <a
            className="mt-3 inline-block text-sm underline"
            href={
              editorHref ??
              `/projects/${encodeURIComponent(projectId)}/editor?media=${encodeURIComponent(item.id)}`
            }
          >
            {copyText("Edit video")}
          </a>
        ) : null}
        <p ref={statusRef} tabIndex={-1} className="mt-ui-4" aria-live="off">
          <StatusBadge
            status={
              readiness === "queued"
                ? "queued"
                : readiness === "failed" || (!readiness && status === "Failed")
                  ? "failed"
                  : readiness === "ready" || (!readiness && status === "Ready")
                    ? "ready"
                    : "processing"
            }
            label={readiness ? readinessLabels[readiness][arabic ? 1 : 0] : copyText(status)}
          />
        </p>
        {compact &&
          readiness &&
          ["queued", "probing", "transcribing", "processing"].includes(readiness) && (
            <p className="ui-caption mt-ui-4 text-text-secondary">
              {
                {
                  queued: copyText("Waiting for inspection"),
                  probing: copyText("Probing video streams"),
                  transcribing: copyText("Transcribing speech"),
                  processing: copyText("Preparing preview"),
                  ready: "",
                  failed: "",
                }[readiness]
              }
            </p>
          )}
        {status === "Processing" && !compact ? (
          <p className="mt-3 text-xs text-muted">
            {item.inspectionStatus === "pending"
              ? copyText("Awaiting inspection and validation.")
              : item.validationStatus === "pending"
                ? copyText("Awaiting validation.")
                : copyText("Awaiting preview derivatives.")}
          </p>
        ) : null}
        {reason ? (
          <p className="overflow-anywhere mt-3 text-sm text-danger">
            {arabic && inspectionDetail ? (
              <>
                {reason}:{" "}
                <bdi dir="auto" lang={contentLanguage(inspectionDetail)}>
                  {displayText(inspectionDetail)}
                </bdi>
              </>
            ) : (
              <bdi dir="auto" lang={contentLanguage(reason)}>
                {displayText(inspectionDetail ? `${reason}: ${inspectionDetail}` : reason)}
              </bdi>
            )}
          </p>
        ) : null}
        {onRetry && (
          <Button
            className="mt-ui-8"
            size="sm"
            loading={retrying ?? false}
            onClick={() => {
              (retryFocus?.current ?? statusRef.current)?.focus();
              onRetry();
            }}
          >
            {unprepared ? copyText("Retry preparation") : copyText("Retry inspection")}
          </Button>
        )}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-danger">
            <bdi dir="auto" lang={contentLanguage(copyText(error))}>
              {displayText(copyText(error))}
            </bdi>
          </p>
        ) : null}
        {status === "Ready" && legacyActions ? (
          <Button
            className="mt-3"
            variant="secondary"
            disabled={loading}
            onClick={() => {
              imageRetry.current = false;
              playerRetry.current = false;
              void refresh().then(() => setPlayerVersion((n) => n + 1));
            }}
          >
            {copyText("Refresh previews")}
          </Button>
        ) : null}
        {playerOpen && preview?.proxy.url ? (
          <div className="mt-3">
            <video
              key={playerVersion}
              ref={videoRef}
              controls
              preload="metadata"
              playsInline
              aria-label={`${copyText("Proxy player for")} ${isolateText(filename)}`}
              className="aspect-video w-full bg-black"
              src={preview.proxy.url}
              onError={() => void retryPlayer()}
              onLoadedMetadata={() => {
                const video = videoRef.current;
                if (video && playback.current.time > 0)
                  video.currentTime = Math.min(playback.current.time, video.duration);
                if (video && playback.current.playing) void video.play().catch(() => {});
              }}
            />
            <Button className="mt-2" variant="secondary" onClick={() => setPlayerOpen(false)}>
              {copyText("Close player")}
            </Button>
          </div>
        ) : null}
        {item.validationStatus === "validated" && legacyActions ? (
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => setAnalysisOpen((open) => !open)}
            aria-expanded={analysisOpen}
          >
            {analysisOpen ? copyText("Close analysis") : copyText("View analysis")}
          </Button>
        ) : null}
        {analysisOpen ? <MediaAnalysisPanel projectId={projectId} mediaId={item.id} /> : null}
      </div>
    </article>
  );
}
