"use client";

import type { CaptionTrack } from "../../editor-contract";
import { CaptionControls } from "../caption-controls";
import { cn } from "../cn";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/surfaces";
import { useId, type ReactNode } from "react";
import type { EditIntent } from "./edit-guard";
import { seconds, timecode, type FrameRate } from "./time";
import type { EditorController } from "./use-editor-controller";
import { clipLabel } from "./track-model";

/** Figma "Inspector / PropertyRow": a label and its read-only value or control. */
export function PropertyRow({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(6.5rem,40%)_1fr] items-center gap-ui-8">
      <dt className="ui-label text-text-secondary">{label}</dt>
      <dd className="min-w-0">
        <div className="timecode min-h-ui-32 truncate rounded-6 border border-border-default bg-surface-sunken px-ui-8 py-ui-4 text-sm">
          {children}
        </div>
        {hint ? (
          <p dir="auto" className="ui-caption mt-ui-4 text-text-muted">
            {hint}
          </p>
        ) : null}
      </dd>
    </div>
  );
}

function Section({
  title,
  children,
  className,
  id,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-heading` : undefined;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={cn("grid gap-ui-12 border-b border-border-default p-ui-12", className)}
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

const fieldClass =
  "mt-ui-4 block w-full min-h-ui-36 rounded-6 border border-border-strong bg-surface-sunken px-ui-8 text-sm timecode disabled:text-text-disabled";

function TrimSplit({
  controller,
  guard,
  onSplitAtPlayhead,
}: {
  controller: EditorController;
  guard: (intent: EditIntent) => string | null;
  onSplitAtPlayhead: () => void;
}) {
  const { start, end, split, setStart, setEnd, setSplit, mutate } = controller;
  const reasonId = useId();
  const draftReason = guard("draft");
  const applyReason = guard("trim") ?? guard("split");
  const inputsDisabled = Boolean(draftReason);
  const applyDisabled = Boolean(applyReason);
  const reason = applyReason ?? draftReason;
  const describedBy = reason ? reasonId : undefined;
  return (
    <Section title="Exact trim and split" id="editor-trim-split">
      <p className="ui-caption text-text-secondary">
        Trim preserves clip placement and composition duration. Empty ranges render as black. Times
        are timeline seconds with up to six decimals (exact microseconds).
      </p>
      {/* Visible reason for the disabled controls below; they reference it as their description. */}
      {reason ? (
        <p id={reasonId} className="ui-caption text-status-warning-text">
          {reason}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-ui-8">
        <label className="ui-label">
          Trim start (timeline seconds)
          <input
            className={fieldClass}
            inputMode="decimal"
            value={start}
            disabled={inputsDisabled}
            aria-keyshortcuts="["
            onChange={(e) => setStart(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !applyDisabled) void mutate("trim");
            }}
          />
        </label>
        <label className="ui-label">
          Trim end (timeline seconds)
          <input
            className={fieldClass}
            inputMode="decimal"
            value={end}
            disabled={inputsDisabled}
            aria-keyshortcuts="]"
            onChange={(e) => setEnd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !applyDisabled) void mutate("trim");
            }}
          />
        </label>
      </div>
      <Button
        disabled={applyDisabled}
        aria-describedby={describedBy}
        onClick={() => void mutate("trim")}
      >
        Apply trim
      </Button>
      <label className="ui-label">
        Split at (timeline seconds)
        <input
          className={fieldClass}
          inputMode="decimal"
          value={split}
          disabled={inputsDisabled}
          onChange={(e) => setSplit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !applyDisabled) void mutate("split");
          }}
        />
      </label>
      <div className="flex flex-wrap gap-ui-8">
        <Button
          disabled={applyDisabled}
          aria-describedby={describedBy}
          onClick={() => void mutate("split")}
        >
          Split clip
        </Button>
        <Button
          variant="secondary"
          disabled={applyDisabled}
          aria-describedby={describedBy}
          onClick={onSplitAtPlayhead}
        >
          Split at playhead
        </Button>
      </div>
      <p className="ui-caption flex flex-wrap items-center gap-ui-4 text-text-muted">
        <Kbd>[</Kbd> <Kbd>]</Kbd> set trim start or end to the playhead · <Kbd>S</Kbd> split at the
        playhead · <Kbd>Enter</Kbd> applies the field
      </p>
    </Section>
  );
}

function DemoCaptionInspector({ track }: { track: CaptionTrack | undefined }) {
  return (
    <Section title="Captions">
      {track ? (
        <dl className="grid gap-ui-8">
          <PropertyRow label="Evidence">
            {track.evidence.kind === "human-timed" ? "Authored sample timing" : "Analysis"}
          </PropertyRow>
          <PropertyRow label="Blocks">{track.blocks.length}</PropertyRow>
          <PropertyRow label="Direction">{track.style.direction}</PropertyRow>
          <PropertyRow label="Safe zone">{track.style.preset}</PropertyRow>
        </dl>
      ) : (
        <p className="ui-caption text-text-secondary">This sample clip has no captions.</p>
      )}
      <p className="ui-caption text-text-secondary">
        Caption timing is source evidence and stays read-only. <Badge tone="info">Planned</Badge> A
        correction workflow is shown in the demo only.
      </p>
    </Section>
  );
}

export function Inspector({
  mode,
  controller,
  projectId,
  rate,
  guard,
  sourceName,
  onSplitAtPlayhead,
}: {
  mode: "live" | "demo";
  controller: EditorController;
  projectId: string;
  rate: FrameRate;
  /** The editor's single editing guard: why an intent cannot run, or null. */
  guard: (intent: EditIntent) => string | null;
  sourceName: (id: string | null) => string | null;
  onSplitAtPlayhead: () => void;
}) {
  const { stored, clip, clips, setSelected } = controller;
  if (!stored) return null;
  const composition = stored.timeline.composition;
  const track = stored.timeline.captionsV1?.find((c) => c.assetId === clip?.sourceId);
  return (
    <div className="grid content-start">
      <Section title="Project overview">
        <dl className="grid gap-ui-8">
          <PropertyRow label="Frame size">
            {composition.width} × {composition.height}
          </PropertyRow>
          <PropertyRow label="Frame rate">
            {composition.frameRate.numerator}/{composition.frameRate.denominator} fps
          </PropertyRow>
          <PropertyRow label="Duration" hint={`${seconds(composition.durationUs)} seconds`}>
            {timecode(BigInt(composition.durationUs), rate)}
          </PropertyRow>
        </dl>
      </Section>
      {clip ? (
        <>
          <Section title={`Selected clip · ${clipLabel(stored, clip.id)}`}>
            <label className="ui-label">
              Selected clip
              <select
                className={fieldClass}
                value={clip.id}
                onChange={(event) => setSelected(event.target.value)}
              >
                {clips.map((item) => (
                  <option key={item.id} value={item.id}>
                    {clipLabel(stored, item.id)} · {seconds(item.timelineStartUs)} s
                  </option>
                ))}
              </select>
            </label>
            <dl className="grid gap-ui-8">
              <PropertyRow label="Source">
                <bdi dir="auto">{sourceName(clip.sourceId) ?? "Saved source"}</bdi>
              </PropertyRow>
              <PropertyRow label="Source in">{timecode(BigInt(clip.inPoint), rate)}</PropertyRow>
              <PropertyRow label="Source out">{timecode(BigInt(clip.outPoint), rate)}</PropertyRow>
              <PropertyRow label="Timeline start">
                {timecode(BigInt(clip.timelineStartUs), rate)}
              </PropertyRow>
              <PropertyRow label="Clip length">
                {timecode(BigInt(clip.outPoint) - BigInt(clip.inPoint), rate)}
              </PropertyRow>
              <PropertyRow
                label="Speed"
                hint="Not available: speed changes need a new-media API (planned)."
              >
                <span className="text-text-disabled">1× (unavailable)</span>
              </PropertyRow>
            </dl>
          </Section>
          <TrimSplit controller={controller} guard={guard} onSplitAtPlayhead={onSplitAtPlayhead} />
        </>
      ) : null}
      <div className="p-ui-12 [&>section]:mt-0">
        {mode === "live" ? (
          <CaptionControls
            projectId={projectId}
            stored={stored}
            assetId={clip?.sourceId ?? null}
            disabled={Boolean(guard("caption"))}
            onBusyChange={(value) => {
              controller.setBusy(value);
              controller.setCaptionSaving(value);
            }}
            onUnavailable={controller.clearProtected}
            onSaved={controller.onSaved}
            onFailure={controller.onCaptionFailure}
          />
        ) : (
          <DemoCaptionInspector track={track} />
        )}
      </div>
    </div>
  );
}
