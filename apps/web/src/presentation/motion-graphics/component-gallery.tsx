"use client";

import type { PlayerRef } from "@remotion/player";
import type { builtinComponents, TimelineCompositionProps } from "@editagent/composition";
import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import { usePlayerRuntime, type PlayerRuntime, type TimelineSnapshot } from "../player-runtime";
import { usePreferences } from "../i18n";
import { Button } from "../ui/button";
import { ErrorState, Skeleton } from "../ui/surfaces";
import { SegmentedControl } from "../ui/tabs";
import arabicSamples from "./arabic-samples.json";
import { useComponentGalleryCopy } from "./copy";
import previewFonts from "./preview-fonts.json";

type Manifest = ReturnType<typeof builtinComponents.list>[number];
/** What the page needs of a manifest. */
export type GalleryComponent = Pick<
  Manifest,
  "name" | "version" | "description" | "duration" | "preview"
>;
type SampleLanguage = "en" | "ar";
type Shape = keyof typeof SHAPES;

const SHAPES = {
  "9:16": { width: 720, height: 1280, picture: "aspect-[9/16]" },
  "16:9": { width: 1280, height: 720, picture: "aspect-video" },
} as const;
const FRAME_RATE = 30;
/** Components that look different with other props get one more picture. */
const VARIANTS: Readonly<Record<string, Readonly<Record<string, Record<string, unknown>>>>> = {
  callout: { "callout-box": { shape: "box" } },
};
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function sampleProps({ name, preview }: GalleryComponent, language: SampleLanguage) {
  const arabic: Record<string, object | undefined> = arabicSamples;
  return { ...preview.props, ...(language === "ar" ? arabic[name] : {}) };
}

/** A timeline that shows one component for its usual time. */
function timelineOf(
  { name, version, duration }: GalleryComponent,
  props: object,
  { width, height }: { width: number; height: number },
): TimelineSnapshot {
  return {
    id: id(1),
    projectId: id(2),
    createdAt: "0",
    composition: {
      width,
      height,
      durationUs: duration.defaultUs,
      frameRate: { numerator: String(FRAME_RATE), denominator: "1" },
    },
    sources: [],
    componentsV1: [{ id: id(3), name, version, props }],
    tracks: [
      {
        id: id(4),
        timelineId: id(1),
        kind: "graphics",
        transitions: [],
        clips: [
          {
            id: id(5),
            trackId: id(4),
            kind: "graphics",
            componentId: id(3),
            sourceId: null,
            text: null,
            effects: [],
            opacity: 1,
            volumeDb: 0,
            timelineStartUs: "0",
            inPoint: "0",
            outPoint: duration.defaultUs,
          },
        ],
      },
    ],
  } as unknown as TimelineSnapshot;
}

/** One picture. It rests on the frame that shows the component best, until someone presses Play. */
function Preview({
  runtime: { Player, previewCompositionProps },
  scene,
  label,
  name,
  component,
  props,
  shape,
}: {
  runtime: PlayerRuntime;
  scene: ComponentType<TimelineCompositionProps>;
  label: string;
  name: string;
  component: GalleryComponent;
  props: object;
  shape: Shape;
}) {
  const copy = useComponentGalleryCopy();
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const [state, setState] = useState<"still" | "playing" | "paused">("still");
  const inputProps = useMemo(
    () => previewCompositionProps(timelineOf(component, props, SHAPES[shape]), previewFonts),
    [previewCompositionProps, component, props, shape],
  );
  const still = Math.floor((Number(component.preview.atUs) * FRAME_RATE) / 1_000_000);

  useEffect(() => {
    if (!player) return;
    const onEnded = () => {
      setState("still");
      player.seekTo(still);
    };
    player.addEventListener("ended", onEnded);
    return () => player.removeEventListener("ended", onEnded);
  }, [player, still]);

  const playing = state === "playing";
  function toggle() {
    if (!player) return;
    if (playing) player.pause();
    else {
      if (state === "still") player.seekTo(0);
      player.play();
    }
    setState(playing ? "paused" : "playing");
  }

  return (
    <>
      {/* One image to assistive technology. Its label has the text that the picture shows. */}
      <div
        role="img"
        aria-label={label}
        className={`relative w-full overflow-hidden rounded-8 bg-black ${SHAPES[shape].picture}`}
      >
        <div dir="ltr" className="composition-canvas">
          <Player
            ref={setPlayer}
            component={scene}
            inputProps={inputProps}
            compositionWidth={inputProps.width}
            compositionHeight={inputProps.height}
            fps={inputProps.fps}
            durationInFrames={inputProps.durationInFrames}
            initialFrame={still}
            // Owner decision, 2026-12-29: docs/contracts/rendering.md, "Remotion licence record".
            acknowledgeRemotionLicense
            controls={false}
            clickToPlay={false}
            doubleClickToFullscreen={false}
            spaceKeyToPlayOrPause={false}
            moveToBeginningWhenEnded={false}
            numberOfSharedAudioTags={0}
            initiallyMuted
            style={{ width: "100%", height: "100%" }}
          />
        </div>
      </div>
      <Button
        variant="secondary"
        size="sm"
        className="justify-self-start"
        icon={
          playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />
        }
        onClick={toggle}
      >
        {playing ? copy.pause : copy.play} <span className="sr-only">{name}</span>
      </Button>
    </>
  );
}

/** Every component package of the composition, with sample props (US-402). */
export function ComponentGallery({ components }: { components: readonly GalleryComponent[] }) {
  const copy = useComponentGalleryCopy();
  const { language } = usePreferences();
  const { runtime, failed: runtimeFailed, retry } = usePlayerRuntime();
  const [fontFailed, setFontFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [shape, setShape] = useState<Shape>("9:16");
  const [sample, setSample] = useState<SampleLanguage>(language);
  const names: Readonly<Record<string, string | undefined>> = copy.names;
  const failed = runtimeFailed || fontFailed;

  const scene = useMemo(() => {
    if (!runtime) return null;
    const { MediaSourceProvider, TimelineComposition } = runtime;
    return function Scene(props: TimelineCompositionProps) {
      return (
        <MediaSourceProvider
          resolve={(font) => `/demo/components/fonts/${encodeURIComponent(font)}`}
          onFontError={() => setFontFailed(true)}
        >
          <TimelineComposition {...props} />
        </MediaSourceProvider>
      );
    };
  }, [runtime]);
  const items = useMemo(
    () =>
      components.flatMap((component) => {
        const props = sampleProps(component, sample);
        return [
          { key: component.name, component, props },
          ...Object.entries(VARIANTS[component.name] ?? {}).map(([key, change]) => ({
            key,
            component,
            props: { ...props, ...change },
          })),
        ];
      }),
    [components, sample],
  );

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid max-w-[90rem] gap-ui-24 px-ui-12 py-ui-24 sm:px-ui-24 sm:py-ui-32"
    >
      <header className="grid gap-ui-12 border-b border-border-default pb-ui-20">
        <h1 className="text-latin-heading-1">{copy.title}</h1>
        <p className="max-w-prose text-text-secondary">{copy.intro}</p>
        <div className="flex flex-wrap items-center gap-x-ui-16 gap-y-ui-8">
          <SegmentedControl
            label={copy.shape}
            value={shape}
            onValueChange={(value) => setShape(value as Shape)}
            options={[
              { value: "9:16", label: copy.portrait },
              { value: "16:9", label: copy.landscape },
            ]}
          />
          <SegmentedControl
            label={copy.sample}
            value={sample}
            onValueChange={(value) => setSample(value as SampleLanguage)}
            options={[
              { value: "en", label: copy.english },
              { value: "ar", label: copy.arabic },
            ]}
          />
        </div>
        <p role="status" className="sr-only">
          {runtime || failed ? "" : copy.loading}
        </p>
      </header>
      {failed ? (
        <div role="alert">
          <ErrorState
            context="media"
            title={copy.failed}
            description={copy.failedBody}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  if (runtimeFailed) retry();
                  setFontFailed(false);
                  setAttempt(attempt + 1);
                }}
              >
                {copy.retry}
              </Button>
            }
          />
        </div>
      ) : (
        <ul
          className={`grid gap-ui-16 ${
            shape === "9:16"
              ? "grid-cols-1 min-[30rem]:grid-cols-2 lg:grid-cols-4"
              : "md:grid-cols-2 xl:grid-cols-3"
          }`}
        >
          {items.map(({ key, component, props }) => {
            const name = names[key] ?? key;
            return (
              <li
                key={key}
                className="grid min-w-0 content-start gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-12"
              >
                <div>
                  <h2 className="font-semibold">{name}</h2>
                  <p className="ui-caption text-text-muted" dir="ltr" lang="en">
                    {component.name}@{component.version}
                  </p>
                </div>
                {runtime && scene ? (
                  <Preview
                    // Another picture starts at rest again.
                    key={`${attempt} ${shape} ${sample}`}
                    runtime={runtime}
                    scene={scene}
                    label={copy.picture(
                      name,
                      runtime.builtinComponents.texts(component, props).join(" — "),
                    )}
                    name={name}
                    component={component}
                    props={props}
                    shape={shape}
                  />
                ) : (
                  <Skeleton className={`w-full ${SHAPES[shape].picture}`} />
                )}
                {/* The manifest speaks to the model and to developers, in English. */}
                <p className="ui-label font-normal text-text-secondary" dir="ltr" lang="en">
                  {component.description}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
