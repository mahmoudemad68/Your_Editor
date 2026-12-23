"use client";

import type { PlayerRef } from "@remotion/player";
import type { TimelineCompositionProps } from "@editagent/composition";
import { Film } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EditorTimeline } from "../../editor-contract";
import type { MediaLibraryApi } from "../../media-library-contract";
import { localizeWorkspaceMessage, usePreferences } from "../i18n";
import { contentLanguage } from "../text/content-language";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/surfaces";
import { useEditorCopy } from "./copy";
import type { PreviewClock } from "./preview-clock";
import { frameAt, frameUs } from "./time";
import { usePreviewMedia } from "./use-preview-media";

/** Remotion, the composition and the domain mapping stay out of the page's own bundle. */
async function loadPlayer() {
  const [{ Player }, { MediaSourceProvider, TimelineComposition }, mapping] = await Promise.all([
    import("@remotion/player"),
    import("@editagent/composition/react"),
    import("@editagent/composition"),
  ]);
  return { Player, MediaSourceProvider, TimelineComposition, ...mapping };
}
type Runtime = Awaited<ReturnType<typeof loadPlayer>>;
type Snapshot = Parameters<Runtime["previewCompositionProps"]>[0];

/** A font the composition needs. The caller supplies a signed URL. */
export interface PreviewFont {
  readonly family: string;
  readonly url: string;
  readonly weight?: string;
  readonly style?: string;
}
const NO_FONTS: readonly PreviewFont[] = [];

function useRuntime() {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    loadPlayer().then(
      (loaded) => alive && setRuntime(loaded),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);
  return {
    runtime,
    failed,
    retry: () => {
      setFailed(false);
      setAttempt((value) => value + 1);
    },
  };
}

/** Registers the fonts before the first frame, so text never paints in a fallback and moves. */
function useFonts(fonts: readonly PreviewFont[]) {
  const [loaded, setLoaded] = useState<readonly PreviewFont[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!fonts.length) return;
    let alive = true;
    const faces = fonts.map(
      ({ family, url, weight = "normal", style = "normal" }) =>
        new FontFace(family, `url(${JSON.stringify(url)})`, { weight, style }),
    );
    setFailed(false);
    Promise.all(faces.map((face) => face.load())).then(
      () => {
        if (!alive) return;
        for (const face of faces) document.fonts.add(face);
        setLoaded(fonts);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
      for (const face of faces) document.fonts.delete(face);
    };
  }, [fonts, attempt]);
  return {
    ready: !fonts.length || loaded === fonts,
    failed: failed && fonts.length > 0,
    retry: () => setAttempt((value) => value + 1),
  };
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 grid place-items-center p-ui-16 text-center text-sm text-white/80">
      <div className="grid justify-items-center gap-ui-8">
        <Film aria-hidden="true" size={28} />
        {children}
      </div>
    </div>
  );
}

/**
 * The saved timeline in the Remotion Player (US-418). It runs the render worker's own composition
 * on props built by the render worker's own mapping, so it shows what a render would show. The
 * preview stage keeps the transport; this component only follows it.
 */
export function CompositionPreview({
  saved,
  projectId,
  media,
  clock,
  playing,
  loop,
  captionsHidden,
  fonts = NO_FONTS,
  onPlayingChange,
  onReadyChange,
}: {
  saved: EditorTimeline;
  projectId: string;
  media: MediaLibraryApi | null;
  clock: PreviewClock;
  playing: boolean;
  loop: boolean;
  captionsHidden: boolean;
  fonts?: readonly PreviewFont[];
  onPlayingChange: (playing: boolean) => void;
  onReadyChange: (ready: boolean) => void;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const { runtime, failed: runtimeFailed, retry: retryRuntime } = useRuntime();
  const { ready: fontsReady, failed: fontsFailed, retry: retryFonts } = useFonts(fonts);
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  // `null` while the runtime loads; "invalid" when the renderer would refuse this timeline too.
  const mapped = useMemo(() => {
    if (!runtime) return null;
    try {
      // The route returns the canonical snapshot; the mapping validates every field again.
      const snapshot = saved.timeline as unknown as Snapshot;
      return {
        props: runtime.previewCompositionProps(snapshot),
        sources: runtime.previewSources(snapshot),
      };
    } catch {
      return "invalid" as const;
    }
  }, [runtime, saved]);
  const composition = mapped === "invalid" ? null : mapped;
  const {
    state: links,
    retry,
    onLinkFailed,
    onLinkLoaded,
  } = usePreviewMedia({
    projectId,
    sourceIds: composition?.sources ?? null,
    media,
    playing,
  });

  const inputProps = useMemo((): TimelineCompositionProps | null => {
    if (!composition) return null;
    const { props } = composition;
    if (!captionsHidden) return props;
    const { captionsV1: _hidden, ...plan } = props.plan;
    return {
      ...props,
      plan: { ...plan, clips: plan.clips.filter((mapped) => mapped.clip.kind !== "caption") },
    };
  }, [composition, captionsHidden]);
  const urls = links.status === "ready" ? links.urls : null;
  // One component identity per set of links: the Player remounts its tree when this changes.
  const Scene = useMemo(() => {
    if (!runtime || !urls) return null;
    const { MediaSourceProvider, TimelineComposition } = runtime;
    const resolve = (name: string) => {
      const url = urls.get(name);
      if (!url) throw new Error("The composition asked for a source without a signed link.");
      return url;
    };
    return function Scene(props: TimelineCompositionProps) {
      return (
        <MediaSourceProvider resolve={resolve}>
          <TimelineComposition {...props} />
        </MediaSourceProvider>
      );
    };
  }, [runtime, urls]);

  const ready = Boolean(player);
  useEffect(() => {
    if (!ready) return;
    onReadyChange(true);
    return () => {
      // Without a Player nothing moves the clock, and it must not start by itself when it returns.
      onReadyChange(false);
      onPlayingChange(false);
    };
  }, [ready, onReadyChange, onPlayingChange]);

  // The clock is timeline time. The Player reports frames only while it plays; a seek already set
  // the exact time, which a rounded frame would overwrite.
  const following = useRef(playing);
  useEffect(() => {
    following.current = playing;
    if (!player) return;
    if (playing) player.play();
    else player.pause();
  }, [player, playing]);
  const { frameRate: rate, durationUs } = saved.timeline.composition;
  useEffect(() => {
    if (!player) return;
    const show = (at: bigint) => player.seekTo(Number(frameAt(at, rate)));
    const onFrame = ({ detail }: { detail: { frame: number } }) => {
      if (following.current) clock.publish(frameUs(BigInt(detail.frame), rate));
    };
    const onEnded = () => {
      following.current = false;
      clock.publish(BigInt(durationUs));
      onPlayingChange(false);
    };
    const onError = () => onPlayingChange(false);
    show(clock.get());
    player.addEventListener("frameupdate", onFrame);
    player.addEventListener("ended", onEnded);
    player.addEventListener("error", onError);
    const stopSeeking = clock.onSeek(show);
    return () => {
      player.removeEventListener("frameupdate", onFrame);
      player.removeEventListener("ended", onEnded);
      player.removeEventListener("error", onError);
      stopSeeking();
    };
  }, [player, clock, rate, durationUs, onPlayingChange]);

  // Media events do not bubble. Capturing them here replaces an expired link and keeps Remotion
  // from throwing an error that carries the signed URL.
  const shown = Scene !== null && inputProps !== null && fontsReady;
  useEffect(() => {
    const node = canvas.current;
    if (!shown || !node) return;
    const url = (event: Event) => (event.target as HTMLMediaElement | HTMLImageElement).src;
    const failed = (event: Event) => {
      event.stopPropagation();
      onLinkFailed(url(event));
    };
    const loaded = (event: Event) => onLinkLoaded(url(event));
    node.addEventListener("error", failed, true);
    node.addEventListener("loadeddata", loaded, true);
    return () => {
      node.removeEventListener("error", failed, true);
      node.removeEventListener("loadeddata", loaded, true);
    };
  }, [shown, onLinkFailed, onLinkLoaded]);

  if (mapped === "invalid")
    return (
      <Notice>
        <p role="status">
          {copyText("This timeline cannot be previewed here. Render it to see the result.")}
        </p>
      </Notice>
    );
  if (runtimeFailed || fontsFailed || links.status === "error") {
    const message = links.status === "error" && links.message;
    return (
      <Notice>
        <p
          role="alert"
          dir="auto"
          {...(message
            ? { lang: contentLanguage(localizeWorkspaceMessage(message, language)) }
            : {})}
        >
          {message
            ? localizeWorkspaceMessage(message, language)
            : copyText("The composition preview could not be loaded.")}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            if (runtimeFailed) retryRuntime();
            if (fontsFailed) retryFonts();
            if (links.status === "error") retry();
          }}
        >
          {copyText("Retry")}
        </Button>
      </Notice>
    );
  }
  if (links.status === "unavailable")
    return (
      <Notice>
        <p role="status">{copyText("A source in this timeline has no playable preview yet.")}</p>
        <Button variant="secondary" size="sm" onClick={retry}>
          {copyText("Retry")}
        </Button>
      </Notice>
    );
  if (!runtime || !shown)
    return (
      <div className="absolute inset-0 grid place-items-center p-ui-16">
        <Skeleton kind="card" className="h-full w-full" />
        <span role="status" className="sr-only">
          {copyText("Loading the composition preview…")}
        </span>
      </div>
    );
  const { Player } = runtime;
  return (
    // The picture is one image to assistive technology: its text is in the caption and clip panels.
    <div
      ref={canvas}
      role="img"
      aria-label={copyText("Composition preview")}
      dir="ltr"
      className="composition-canvas"
      data-preview-state-sha256={saved.stateSha256}
    >
      <Player
        ref={setPlayer}
        component={Scene}
        inputProps={inputProps}
        compositionWidth={inputProps.width}
        compositionHeight={inputProps.height}
        fps={inputProps.fps}
        durationInFrames={inputProps.durationInFrames}
        loop={loop}
        controls={false}
        clickToPlay={false}
        doubleClickToFullscreen={false}
        spaceKeyToPlayOrPause={false}
        moveToBeginningWhenEnded={false}
        // The preview has no sound, so it reserves no audio tags.
        numberOfSharedAudioTags={0}
        initiallyMuted
        style={{ width: "100%", height: "100%" }}
        errorFallback={() => (
          <div style={{ color: "#ffffff", padding: 16 }}>
            {copyText("The composition preview could not be loaded.")}
          </div>
        )}
      />
    </div>
  );
}
