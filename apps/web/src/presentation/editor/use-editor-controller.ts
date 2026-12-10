"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  EditorDownload,
  EditorRender,
  EditorTimeline,
  EditorApi,
} from "../../editor-contract";
import type { ApiResult } from "../../project-contract";
import type { JobEventStream } from "../../job-contract";
import { seconds, secondsToUs } from "./time";

const terminal = (job: EditorRender | null) =>
  job && ["Completed", "Failed", "Cancelled"].includes(job.status);

export function useEditorController({
  projectId,
  mediaId,
  initialTimelineId,
  api,
  stream,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api: EditorApi;
  stream: JobEventStream;
}) {
  const [conflict, setConflict] = useState(false);
  const [review, setReview] = useState<EditorTimeline | null>(null);
  const [loading, setLoading] = useState(Boolean(initialTimelineId));
  const [stored, setStored] = useState<EditorTimeline | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [start, setStart] = useState("0"),
    [end, setEnd] = useState("0"),
    [split, setSplit] = useState("0");
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [job, setJob] = useState<EditorRender | null>(null);
  const [download, setDownload] = useState<EditorDownload | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const mutating = useRef(false);
  const active = useRef<AbortController | null>(null);
  const renderRequest = useRef<string | null>(null);
  const clips = useMemo(
    () =>
      stored?.timeline.tracks
        .filter((track) => !track.kind || track.kind === "video")
        .flatMap((track) => track.clips) ?? [],
    [stored],
  );
  const clip = clips.find((c) => c.id === selected) ?? clips[0];
  const clipId = clip?.id,
    clipIn = clip?.inPoint,
    clipOut = clip?.outPoint,
    clipStart = clip?.timelineStartUs;
  const running = Boolean(job && !terminal(job));

  const onUnavailable = useCallback(() => {
    setStored(null);
    setJob(null);
    setDownload(null);
    setReview(null);
  }, []);
  const accept = useCallback(
    <T>(result: ApiResult<T>): T | null => {
      if (result.ok) return result.data;
      setError(result.message);
      if ([409, 412].includes(result.status)) setConflict(true);
      if ([401, 403, 404].includes(result.status)) onUnavailable();
      return null;
    },
    [onUnavailable],
  );

  const load = useCallback(
    async (id: string, reviewOnly = false) => {
      if (mutating.current) return;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      if (!reviewOnly) {
        setError(null);
        setDownload(null);
      }
      const result = await api.read(projectId, id, controller.signal);
      if (!controller.signal.aborted) {
        const next = accept(result);
        if (next && reviewOnly) setReview(next);
        if (next && !reviewOnly) {
          setStored(next);
          setConflict(false);
          setReview(null);
        }
        setBusy(false);
        setLoading(false);
      }
    },
    [accept, api, projectId],
  );
  useEffect(() => {
    if (initialTimelineId) void load(initialTimelineId);
    return () => active.current?.abort();
  }, [initialTimelineId, load]);
  // Initialize a changed clip before paint, so a late passive effect cannot erase user input.
  useLayoutEffect(() => {
    if (!clipId || clipIn === undefined || clipOut === undefined || clipStart === undefined) return;
    const a = BigInt(clipStart),
      b = a + BigInt(clipOut) - BigInt(clipIn);
    setStart(seconds(String(a)));
    setEnd(seconds(String(b)));
    setSplit(seconds(String((a + b) / 2n)));
  }, [clipId, clipIn, clipOut, clipStart]);

  useEffect(() => {
    if (!job || terminal(job)) return;
    const controller = new AbortController();
    const jobId = job.jobId;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const result = await api.job(projectId, jobId, controller.signal);
      if (controller.signal.aborted) return;
      const next = accept(result);
      if (next) setJob(next);
      if (!next || !terminal(next)) timer = setTimeout(() => void refresh(), 1500);
    };
    timer = setTimeout(() => void refresh(), 500);
    const stop = stream.subscribe(projectId, {
      reconcile: () => {
        if (!controller.signal.aborted) {
          clearTimeout(timer);
          timer = setTimeout(() => void refresh(), 0);
        }
      },
      event: (event) => {
        if (event.jobId === jobId && event.kind === "progress") setProgress(event.percentage);
      },
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
      stop();
    };
  }, [api, projectId, job?.jobId, job?.status, accept, stream]);

  function invalidateExport() {
    setDownload(null);
    setJob(null);
    renderRequest.current = null;
  }

  function onSaved(next: EditorTimeline) {
    setStored(next);
    invalidateExport();
  }

  function onCaptionFailure(status: number) {
    if (status === 409 || status === 412) setConflict(true);
  }

  async function mutate(
    operation: "create" | "trim" | "split" | "render" | "cancel" | "download",
    options?: {
      selectedMedia?: string;
      atUs?: string;
      clip?: typeof clip;
      trim?: { startUs: string; endUs: string };
    },
  ) {
    if (
      busy ||
      mutating.current ||
      (conflict && operation !== "download" && operation !== "cancel")
    )
      return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const source = options?.selectedMedia ?? mediaId;
    const target = options?.clip ?? clip;
    mutating.current = true;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    const take = <T>(result: ApiResult<T>) => (controller.signal.aborted ? null : accept(result));
    try {
      if (operation === "create" && source) {
        const next = take(await api.create(projectId, source, controller.signal));
        if (controller.signal.aborted) return;
        if (next) {
          setStored(next);
          const url = new URL(window.location.href);
          url.searchParams.set("timeline", next.timeline.id);
          window.history.replaceState(null, "", url);
        }
      } else if ((operation === "trim" || operation === "split") && stored && target) {
        const body = {
          stateSha256: stored.stateSha256,
          clipId: target.id,
          ...(operation === "trim"
            ? (options?.trim ?? { startUs: secondsToUs(start), endUs: secondsToUs(end) })
            : { atUs: options?.atUs ?? secondsToUs(split) }),
        };
        const next = take(
          await api.edit(projectId, stored.timeline.id, operation, body, controller.signal),
        );
        if (!controller.signal.aborted && next) {
          onSaved(next);
        }
      } else if (operation === "render" && stored) {
        renderRequest.current ??= `req_${crypto.randomUUID().replace(/-/g, "")}`;
        const next = take(
          await api.render(
            projectId,
            stored.timeline.id,
            stored.stateSha256,
            renderRequest.current,
            controller.signal,
          ),
        );
        if (!controller.signal.aborted && next) {
          setJob(next);
          setDownload(null);
          setProgress(null);
          renderRequest.current = null;
        }
      } else if (operation === "cancel" && job) {
        const next = take(await api.cancel(projectId, job.jobId, controller.signal));
        if (!controller.signal.aborted && next) setJob(next);
      } else if (operation === "download" && job?.status === "Completed") {
        const next = take(await api.download(projectId, job.jobId, controller.signal));
        if (!controller.signal.aborted && next) setDownload(next);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : "The edit could not be completed.");
    } finally {
      mutating.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return {
    stored,
    clip,
    clips,
    selected,
    setSelected,
    start,
    setStart,
    end,
    setEnd,
    split,
    setSplit,
    error,
    busy,
    setBusy,
    job,
    download,
    progress,
    running,
    conflict,
    review,
    loading,
    load,
    mutate,
    onSaved,
    onUnavailable,
    onCaptionFailure,
  };
}

export type EditorController = ReturnType<typeof useEditorController>;
