"use client";

import { usePreferences } from "../../preferences-provider";
import { localizeEditorError } from "../capability-copy";
import { useEditorCopy } from "../copy";

import { useId, useState, type FormEvent } from "react";
import { usePanelDraft } from "../panel-draft";
import type {
  DemoCaptionCorrection,
  DemoPanelEdit,
  DemoPanelEditorApi,
  DemoPanelTimeline,
} from "../../../contracts/demo-panels-port";
import {
  PLATFORM_PRESETS,
  platformName,
  type TargetPlatform,
} from "../../../contracts/platform-presets";
import type { CaptionTrack } from "../../../editor-contract";
import { CaptionControlsForm, type LiveCaptionControls } from "../../caption-controls";
import { Button } from "../../ui/button";
import { seconds, secondsToUs, timecode, type FrameRate } from "../time";
import { blockText } from "./caption-model";
import { CaptionGuide, CaptionText } from "./caption-preview";
import { CaptionSidecar } from "./caption-sidecar";
import { CaptionStyleFields, initialCaptionStyle, validCaptionColors } from "./caption-style";
import {
  DemoBadge,
  panelCard,
  panelField,
  panelNote,
  PanelInspector,
  PanelNotice,
} from "./panel-ui";

const PAGE_SIZE = 16;

export type SaveDemoEdit = (edit: DemoPanelEdit) => Promise<boolean>;

function CorrectionForm({
  block,
  onSave,
  disabled,
}: {
  block: CaptionTrack["blocks"][number];
  onSave: (value: DemoCaptionCorrection) => Promise<boolean>;
  disabled: boolean;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const [text, setText] = useState(() => blockText(block));
  const [start, setStart] = useState(() => seconds(block.startUs));
  const [end, setEnd] = useState(() => seconds(block.endUs));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  usePanelDraft(
    text !== blockText(block) || start !== seconds(block.startUs) || end !== seconds(block.endUs),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setError(null);
    try {
      const startUs = secondsToUs(start.trim());
      const endUs = secondsToUs(end.trim());
      if (BigInt(startUs) >= BigInt(endUs))
        throw new Error("Enter an end time after the start time.");
      if (!text.trim()) throw new Error("Enter replacement caption text.");
      void onSave({ text: text.trim(), startUs, endUs });
    } catch (failure) {
      setError(
        localizeEditorError(
          failure instanceof Error ? failure.message : "Check the sample caption timing.",
          language,
          undefined,
          copyText("Check the sample caption timing."),
        ),
      );
    }
  }

  return (
    <form className={panelCard} onSubmit={submit} aria-label={copyText("Demo caption correction")}>
      <h3 className="ui-label">{copyText("Correct sample caption · Demo")}</h3>
      <p className={panelNote} dir="auto">
        {copyText("Edits apply to the sample caption layer. Source evidence stays intact.")}
      </p>
      <fieldset disabled={disabled} className="grid min-w-0 gap-ui-8">
        <label className="ui-label grid gap-ui-4">
          {copyText("Sample caption text") + " "}
          <textarea
            dir="auto"
            rows={3}
            maxLength={300}
            required
            value={text}
            className={panelField}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="grid grid-cols-2 gap-ui-8">
          <label className="ui-label grid gap-ui-4">
            {copyText("Start (source seconds)") + " "}
            <input
              dir="ltr"
              className={`${panelField} timecode`}
              inputMode="decimal"
              required
              value={start}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label className="ui-label grid gap-ui-4">
            {copyText("End (source seconds)") + " "}
            <input
              dir="ltr"
              className={`${panelField} timecode`}
              inputMode="decimal"
              required
              value={end}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
        </div>
        {error ? (
          <p id={errorId} role="alert" className="ui-caption text-status-danger-text">
            {error}
          </p>
        ) : null}
        <Button variant="primary" size="sm" type="submit">
          {copyText("Save demo correction")}
        </Button>
      </fieldset>
    </form>
  );
}

function DemoCaptionStyle({
  track,
  stored,
  disabled,
  onChange,
  onSave,
}: {
  track: CaptionTrack;
  stored: DemoPanelTimeline;
  disabled: boolean;
  onChange: (value: CaptionTrack["style"]) => void;
  onSave: SaveDemoEdit;
}) {
  const copyText = useEditorCopy();
  const initial = track.style ?? initialCaptionStyle(stored);
  const [style, setStyle] = useState(initial);
  usePanelDraft(JSON.stringify(style) !== JSON.stringify(initial));
  return (
    <div className={panelCard}>
      <CaptionStyleFields
        style={style}
        disabled={disabled}
        onChange={(value) => {
          setStyle(value);
          onChange(value);
        }}
      >
        <Button
          size="sm"
          variant="primary"
          disabled={!validCaptionColors(style)}
          onClick={() => void onSave({ kind: "caption-style", trackId: track.id, style })}
        >
          {copyText("Save demo caption style")}
        </Button>
      </CaptionStyleFields>
    </div>
  );
}

export function CaptionsPanel({
  projectId,
  mode,
  stored,
  track,
  rate,
  onSeekSource,
  live,
  demo,
  onSave,
  blocked,
  platform,
  setPlatform,
  highlight,
  setHighlight,
  captionsAvailable,
  inspectorTarget,
}: {
  projectId: string;
  mode: "live" | "demo";
  stored: DemoPanelTimeline | null;
  track: CaptionTrack | undefined;
  rate: FrameRate;
  onSeekSource: (time: bigint) => void;
  live: LiveCaptionControls;
  demo: DemoPanelEditorApi | null;
  onSave: SaveDemoEdit;
  blocked: string | null;
  platform: TargetPlatform;
  setPlatform: (value: TargetPlatform) => void;
  highlight: boolean;
  setHighlight: (value: boolean) => void;
  captionsAvailable: boolean;
  inspectorTarget: HTMLElement | null;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const [selection, setSelection] = useState<{ page: number; index: number }>({
    page: 0,
    index: 0,
  });
  const [correcting, setCorrecting] = useState(false);
  const [draft, setDraft] = useState<{
    from: CaptionTrack["style"];
    style: CaptionTrack["style"];
  } | null>(null);
  const isDemo = mode === "demo";
  const blocks = track?.blocks ?? [];
  const lastPage = Math.max(0, Math.ceil(blocks.length / PAGE_SIZE) - 1);
  const page = Math.min(selection.page, lastPage);
  const selected = blocks[selection.index];
  const selectedText = selected ? blockText(selected) : copyText("Caption sample");
  const style = isDemo
    ? ((draft && draft.from === track?.style ? draft.style : track?.style) ??
      initialCaptionStyle(stored))
    : live.style;
  const heading = copyText("Caption segments");
  return (
    <section
      aria-label={copyText("Caption track")}
      className="grid min-w-0 content-start gap-ui-12"
    >
      <div className="grid gap-ui-8">
        {isDemo ? (
          <span className="justify-self-start">
            <DemoBadge />
          </span>
        ) : null}
        <h3 className="text-sm font-semibold">{heading}</h3>
        <PanelNotice>
          {isDemo
            ? copyText(
                "Demo correction edits the sample captions. The source transcript stays intact.",
              )
            : copyText("Source wording and timing are read-only. Correction is available in demo.")}
        </PanelNotice>
      </div>
      {blocks.length > 0 ? (
        <>
          <ul aria-label={copyText("Caption cues")} className="grid gap-ui-4">
            {blocks.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((block, offset) => {
              const index = page * PAGE_SIZE + offset;
              return (
                <li key={index}>
                  <button
                    type="button"
                    aria-pressed={selection.index === index}
                    className="grid min-h-ui-44 w-full min-w-0 gap-ui-4 rounded-6 border border-border-strong p-ui-8 text-start hover:bg-action-neutral-hover aria-pressed:bg-timeline-selection-surface aria-pressed:border-timeline-selection"
                    onClick={() => {
                      setSelection({ page, index });
                      setCorrecting(false);
                      onSeekSource(BigInt(block.startUs));
                    }}
                  >
                    <span className="timecode ui-caption text-text-secondary" dir="ltr">
                      {timecode(BigInt(block.startUs), rate)} –{" "}
                      {timecode(BigInt(block.endUs), rate)}
                    </span>
                    <CaptionText text={blockText(block)} />
                  </button>
                </li>
              );
            })}
          </ul>
          {lastPage > 0 ? (
            <div className="flex flex-wrap items-center gap-ui-8">
              <Button
                size="sm"
                disabled={page === 0}
                onClick={() => setSelection({ page: page - 1, index: (page - 1) * PAGE_SIZE })}
              >
                {copyText("Previous cues")}
              </Button>
              <p role="status" className={panelNote} dir="auto">
                {page + 1} / {lastPage + 1}
              </p>
              <Button
                size="sm"
                disabled={page === lastPage}
                onClick={() => setSelection({ page: page + 1, index: (page + 1) * PAGE_SIZE })}
              >
                {copyText("Next cues")}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <p className={panelNote} dir="auto">
          {stored
            ? copyText("No captions for the selected source.")
            : copyText("Open a timeline to view its captions.")}
        </p>
      )}
      {isDemo && blocked ? <p className="ui-caption text-status-warning-text">{blocked}</p> : null}
      {isDemo && track && selected && demo ? (
        <>
          <Button
            size="sm"
            aria-expanded={correcting}
            disabled={Boolean(blocked)}
            onClick={() => setCorrecting((value) => !value)}
          >
            {correcting
              ? copyText("Close demo correction")
              : copyText("Correct selected cue · Demo")}
          </Button>
          {correcting ? (
            <CorrectionForm
              key={`${track.id}:${selection.index}:${selected.startUs}:${selected.endUs}:${selectedText}`}
              block={selected}
              disabled={Boolean(blocked)}
              onSave={(correction) =>
                onSave({
                  kind: "caption-correction",
                  trackId: track.id,
                  index: selection.index,
                  correction,
                })
              }
            />
          ) : null}
        </>
      ) : null}
      <PanelInspector target={inspectorTarget}>
        <div className={panelCard}>
          <h3 className="ui-label">{copyText("Caption style guide")}</h3>
          <label className="ui-label grid gap-ui-4">
            {copyText("Platform guide") + " "}
            <select
              className={panelField}
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
            >
              {PLATFORM_PRESETS.map(({ id }) => (
                <option key={id} value={id}>
                  {platformName(id, language)}
                </option>
              ))}
            </select>
          </label>
          <CaptionGuide
            platform={platform}
            style={style}
            text={selectedText}
            highlight={isDemo && highlight}
            demo={isDemo}
          />
          {isDemo ? (
            <Button size="sm" aria-pressed={highlight} onClick={() => setHighlight(!highlight)}>
              {copyText("Word-highlight preview · Demo")}
            </Button>
          ) : null}
        </div>
        {isDemo ? (
          <>
            {track && stored && demo ? (
              <DemoCaptionStyle
                key={JSON.stringify(track.style)}
                track={track}
                stored={stored}
                disabled={Boolean(blocked)}
                onChange={(value) => setDraft({ from: track.style, style: value })}
                onSave={onSave}
              />
            ) : null}
            {demo && stored ? (
              <CaptionSidecar
                key={stored.stateSha256}
                ready={captionsAvailable}
                prepare={(signal) =>
                  demo.prepareDemoSidecar(projectId, stored.timeline.id, stored.stateSha256, signal)
                }
              />
            ) : null}
          </>
        ) : (
          <>
            {stored ? (
              <div className={panelCard}>
                <CaptionControlsForm controls={live} reason={blocked} />
              </div>
            ) : null}
            <div className={panelCard}>
              <h3 className="ui-label">{copyText("Caption export")}</h3>
              <p className={panelNote} dir="auto">
                {copyText(
                  "Saved source-bound captions can be burned into an MP4 render. SRT and WebVTT sidecars are available in demo.",
                )}
              </p>
            </div>
          </>
        )}
      </PanelInspector>
    </section>
  );
}
