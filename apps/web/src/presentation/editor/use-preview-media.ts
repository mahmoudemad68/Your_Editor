"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FontApi } from "../../contracts/fonts-port";
import type { MediaLibraryApi } from "../../media-library-contract";
import { MediaRequestQueue } from "../media/request-queue";

export type PreviewMediaState =
  | { status: "loading" }
  | { status: "unavailable" }
  /** `message` is the media route's own error code; null when the browser could not play a link. */
  | { status: "error"; message: string | null }
  | { status: "ready"; urls: ReadonlyMap<string, string>; frameRates: FrameRates };

/** Constant rate of a video's original, by source id. A proxy has its own rate. */
export type FrameRates = ReadonlyMap<string, { numerator: number; denominator: number }>;
export interface PreviewSource {
  readonly id: string;
  readonly kind: string;
}

/** Replace a link at four fifths of its lifetime, before the storage starts to refuse it. */
const REFRESH_AT = 0.8;
const MAX_TIMER_MS = 2_147_483_647;

/** Stands for all text fonts in the set of failed links: the composition loads them together. */
const FONTS = "fonts";

/**
 * Signed URLs for the pictures and the text fonts of a composition, by source and font id. A still
 * picture is its validated original, a video is its proxy.
 * Both come from the existing authorized routes.
 * Links are replaced before they expire, but never while the preview plays, because a new `src`
 * reloads the video. A link that fails is replaced once; a second failure is shown to the user.
 */
export function usePreviewMedia({
  projectId,
  sources,
  fontIds,
  media,
  fonts,
  playing,
}: {
  projectId: string;
  /** Null while the composition is unknown. */
  sources: readonly PreviewSource[] | null;
  fontIds: readonly string[];
  media: MediaLibraryApi | null;
  fonts: FontApi;
  playing: boolean;
}) {
  const [state, setState] = useState<PreviewMediaState>({ status: "loading" });
  const [request, setRequest] = useState(0);
  const [expiring, setExpiring] = useState(false);
  /** Sources whose link failed and has not worked since. */
  const failed = useRef(new Set<string>());
  const replacing = useRef(false);
  const key = sources && JSON.stringify([sources, fontIds]);

  useEffect(() => {
    if (key === null) return;
    const [pictures, typefaces] = JSON.parse(key) as [PreviewSource[], string[]];
    const ids = [...pictures.map(({ id }) => id), ...typefaces];
    if (pictures.length && !media) {
      setState({ status: "unavailable" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setExpiring(false);
    // Links that still work stay on screen while their replacements load.
    setState((previous) =>
      previous.status === "ready" && ids.every((id) => previous.urls.has(id))
        ? previous
        : { status: "loading" },
    );
    const queue = new MediaRequestQueue(4);
    void Promise.all([
      Promise.all(
        pictures.map(({ id }) =>
          queue.run(signal, () => media!.getMediaPreview(projectId, id, { signal })),
        ),
      ),
      Promise.all(
        typefaces.map((id) => queue.run(signal, () => fonts.file(projectId, id, signal))),
      ),
    ]).then(
      ([results, files]) => {
        if (signal.aborted) return;
        const urls = new Map<string, string>();
        const frameRates = new Map<string, { numerator: number; denominator: number }>();
        let lifetime = Infinity;
        for (const [index, result] of results.entries()) {
          if (!result.ok) return setState({ status: "error", message: result.message });
          const { id, kind } = pictures[index]!;
          const { image, proxy, frameRate, expiresInSeconds } = result.data;
          const picture = kind === "image" ? image : proxy;
          if (!picture?.available || !picture.url) return setState({ status: "unavailable" });
          urls.set(id, picture.url);
          if (frameRate)
            frameRates.set(id, {
              numerator: Number(frameRate.numerator),
              denominator: Number(frameRate.denominator),
            });
          lifetime = Math.min(lifetime, expiresInSeconds);
        }
        for (const [index, file] of files.entries()) {
          if (!file.ok) return setState({ status: "error", message: null });
          urls.set(typefaces[index]!, file.data.url);
          lifetime = Math.min(lifetime, file.data.expiresInSeconds);
        }
        replacing.current = false;
        setState({ status: "ready", urls, frameRates });
        if (Number.isFinite(lifetime))
          timer = setTimeout(
            () => setExpiring(true),
            Math.min(MAX_TIMER_MS, Math.max(1000, lifetime * 1000 * REFRESH_AT)),
          );
      },
      () => {
        if (!signal.aborted) setState({ status: "error", message: null });
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, media, fonts, projectId, request]);

  useEffect(() => {
    if (expiring && !playing) setRequest((value) => value + 1);
  }, [expiring, playing]);

  /** The user asked again. */
  const retry = useCallback(() => {
    failed.current.clear();
    setState({ status: "loading" });
    setRequest((value) => value + 1);
  }, []);
  // The Player may add a media fragment to a link.
  const urls = state.status === "ready" ? state.urls : null;
  const sourceOf = useCallback(
    (src: string) =>
      [...(urls ?? [])].find(
        ([, url]) => src.split("#")[0] === new URL(url).href.split("#")[0],
      )?.[0],
    [urls],
  );
  const replace = useCallback((id: string | undefined) => {
    if (replacing.current) return; // Several clips can report the same expiry.
    if (!id || failed.current.has(id)) return setState({ status: "error", message: null });
    failed.current.add(id);
    replacing.current = true;
    setRequest((value) => value + 1);
  }, []);
  const onLinkFailed = useCallback((src: string) => replace(sourceOf(src)), [replace, sourceOf]);
  const onFontFailed = useCallback(() => replace(FONTS), [replace]);
  const onLinkLoaded = useCallback(
    (src: string) => {
      const id = sourceOf(src);
      if (id) failed.current.delete(id);
    },
    [sourceOf],
  );

  return { state, retry, onLinkFailed, onFontFailed, onLinkLoaded };
}
