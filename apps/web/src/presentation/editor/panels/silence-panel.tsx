"use client";

import { Play, Square } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  SILENCE_PADDING_US,
  type SilenceCut,
  type SilencePaddingUs,
  type SilenceReceipt,
} from "../../../silence-contract";
import { useAnnouncement } from "../../caption-controls";
import { cn } from "../../cn";
import { usePreferences } from "../../preferences-provider";
import { contentLanguage } from "../../text/content-language";
import { Badge } from "../../ui/badge";
import { Banner } from "../../ui/banner";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/choices";
import { Dialog } from "../../ui/dialog";
import { Select } from "../../ui/fields";
import { localizeEditorError } from "../capability-copy";
import { useEditorCopy, type EditorCopy } from "../copy";
import type { AuditionCut, AuditionStatus, CutAudition } from "../cut-audition";
import { usePanelDraft } from "../panel-draft";
import { seconds, timecode, type FrameRate } from "../time";
import type { SilenceOutcome, SilenceReview, SilenceReviewState } from "../use-silence-review";
import { panelCard, panelNote } from "./panel-ui";

const spanUs = (range: { startUs: string; endUs: string }) =>
  BigInt(range.endUs) - BigInt(range.startUs);

function outcomeText(outcome: SilenceOutcome, copyText: EditorCopy): string {
  if (outcome.kind === "undone") return copyText("The silences were put back.");
  return copyText("Silences removed. Cuts: {count}. Time removed: {duration} s.", {
    count: outcome.cutCount,
    duration: seconds(outcome.removedUs),
  });
}

/** What the proposal says about the clip, or null while there is no usable answer. */
function proposalText(state: SilenceReviewState, clip: string, copyText: EditorCopy) {
  if (state.kind === "ready")
    return state.proposal.cuts.length
      ? copyText("Proposed cuts in {clip}: {count}.", { clip, count: state.proposal.cuts.length })
      : copyText("No silence in {clip} can be removed safely with this setting.", { clip });
  if (state.kind !== "missing") return null;
  switch (state.code) {
    case "analysis_unavailable":
      return copyText("The analysis of this video is not ready yet. Try again after it finishes.");
    case "silence_not_measured":
      return copyText("Silence was not measured for this video, so no cuts can be proposed.");
    case "transcript_unavailable":
      return copyText(
        "This video has no finished transcript. Speech cannot be protected without one, so no cuts are proposed.",
      );
  }
}

/**
 * The newer of the last edit and the proposal on screen, for the status region. The proposal that
 * an edit itself brings up belongs to that edit, so it does not cut the result short. Every later
 * proposal (another padding, clip or retry) is newer, and the result is never announced again.
 */
function useNewestEvent({ outcome, state, proposalKey }: SilenceReview) {
  const [seen, setSeen] = useState({ outcome, proposalKey, superseded: true });
  const next =
    seen.outcome !== outcome
      ? { outcome, proposalKey, superseded: false }
      : !seen.superseded && seen.proposalKey !== proposalKey
        ? { ...seen, superseded: true }
        : seen;
  if (next !== seen) setSeen(next);
  if (outcome && !next.superseded) return outcome;
  return state.kind === "ready" || state.kind === "missing" ? state : null;
}

/** What a creator has to know about the sound of a cut. A cut that fails is never just silent. */
function auditionText(status: AuditionStatus, copyText: EditorCopy): string {
  switch (status) {
    case "loading":
      return copyText("Loading the source speech…");
    case "playing":
      return copyText("Source speech · mono · before edits");
    case "blocked":
      return copyText("The browser blocked the sound. Use Retry on the cut to hear it.");
    case "failed":
      return copyText("The preview could not be loaded. The preview area shows the reason.");
    case "unavailable":
      return copyText(
        "The source speech of this video is not available, so this cut cannot be heard here.",
      );
    case "unverified":
      return copyText(
        "The timing of this video's preview is not checked yet, so its cuts cannot be heard here.",
      );
    case "no-frames":
      return copyText(
        "This browser does not report when it shows a picture, so this cut cannot be heard here. Use an up-to-date browser, then Retry.",
      );
    case "uncovered":
      return copyText(
        "The picture of this video does not cover this whole cut, so it cannot be heard here.",
      );
    case "too-long":
      return copyText("This cut is longer than 5 minutes, so it cannot be heard here.");
    case "unsupported":
      return copyText(
        "This cut does not match one part of its source, so it cannot be heard here.",
      );
  }
}

const runs = (status: AuditionStatus | null) => status === "loading" || status === "playing";

function CutRow({
  cut,
  number,
  rate,
  selected,
  disabled,
  audition,
  onSelect,
  onPreview,
  onStop,
}: {
  cut: SilenceCut;
  number: number;
  rate: FrameRate;
  selected: boolean;
  disabled: boolean;
  /** The state of this cut's preview, or null when another cut or none is on review. */
  audition: AuditionStatus | null;
  /** Absent for a viewer, who can read and listen but not choose. */
  onSelect: ((chosen: boolean) => void) | null;
  onPreview: () => void;
  onStop: () => void;
}) {
  const copyText = useEditorCopy();
  const noteId = useId();
  const running = runs(audition);
  const retry =
    audition === "blocked" ||
    audition === "failed" ||
    audition === "unavailable" ||
    audition === "no-frames" ||
    audition === "unverified";
  const text = (
    <span className="grid gap-ui-2">
      <span className="ui-label">
        {copyText("Cut {number}", { number })}
        {" · "}
        {copyText("{count} s", { count: seconds(String(spanUs(cut.timeline))) })}
      </span>
      <span className="ui-caption timecode text-text-secondary rtl:text-right" dir="ltr">
        <span className="whitespace-nowrap">{timecode(BigInt(cut.timeline.startUs), rate)}</span>
        {" – "}
        <span className="whitespace-nowrap">{timecode(BigInt(cut.timeline.endUs), rate)}</span>
      </span>
      {cut.loudestRmsDbfs === null ? null : (
        <span className="ui-caption text-text-secondary">
          {copyText("Loudest point: {level} dBFS", { level: cut.loudestRmsDbfs.toFixed(0) })}
        </span>
      )}
    </span>
  );
  return (
    <li className="flex flex-wrap items-center justify-between gap-ui-4 border-t border-border-default py-ui-4 first:border-t-0">
      {onSelect ? (
        <Checkbox
          label={text}
          checked={selected}
          disabled={disabled}
          className="min-w-0 flex-1 ps-0"
          onChange={(event) => onSelect(event.target.checked)}
        />
      ) : (
        <div className="min-w-0 flex-1 py-ui-4">{text}</div>
      )}
      <Button
        size="sm"
        icon={running ? <Square size={14} /> : <Play size={14} />}
        aria-label={
          running
            ? copyText("Stop the preview of cut {number}", { number })
            : retry
              ? copyText("Retry cut {number}", { number })
              : copyText("Preview cut {number}", { number })
        }
        aria-describedby={audition ? noteId : undefined}
        onClick={running ? onStop : onPreview}
      >
        {running ? copyText("Stop") : retry ? copyText("Retry") : copyText("Preview")}
      </Button>
      {audition ? (
        <p
          id={noteId}
          className={cn(
            "ui-caption basis-full",
            running ? "text-text-secondary" : "text-status-danger-text",
          )}
        >
          {auditionText(audition, copyText)}
        </p>
      ) : null}
    </li>
  );
}

function HistoryRow({
  receipt,
  onUndo,
  unavailable,
  describedBy,
}: {
  receipt: SilenceReceipt;
  onUndo: (() => void) | null;
  unavailable: boolean;
  describedBy: string | undefined;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const saved = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const time = saved.format(new Date(receipt.createdAt));
  return (
    <li className="flex flex-wrap items-center justify-between gap-ui-8 border-t border-border-default py-ui-8 first:border-t-0">
      <span className="grid min-w-0 gap-ui-2">
        <time dateTime={receipt.createdAt} className="ui-label">
          {time}
        </time>
        <span className="ui-caption text-text-secondary">
          {copyText("Cuts: {count} · {duration} s", {
            count: receipt.cutCount,
            duration: seconds(receipt.removedUs),
          })}
        </span>
      </span>
      <span className="flex items-center gap-ui-8">
        <Badge tone="neutral">
          {receipt.status === "undone" ? copyText("Undone") : copyText("Removed")}
        </Badge>
        {onUndo ? (
          <Button
            size="sm"
            aria-label={copyText("Undo the silence edit of {time}", { time })}
            aria-disabled={unavailable || undefined}
            aria-describedby={describedBy}
            onClick={unavailable ? undefined : onUndo}
          >
            {copyText("Undo")}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/**
 * Creator review of the proposed silence cuts (docs/contracts/silence-review.md). Every cut can be
 * heard, chosen and left out, and nothing is saved before the creator confirms the selection.
 */
export function SilencePanel({
  review,
  mode,
  rate,
  clipLabel,
  canEdit,
  blocked,
  reloadBlocked,
  audition,
  onPreview,
  onStopPreview,
  onSelectClip,
}: {
  review: SilenceReview;
  mode: "live" | "demo";
  rate: FrameRate;
  clipLabel: string | null;
  /** Hides every control that edits. The server decides the role again on each request. */
  canEdit: boolean;
  /** Why no edit can be saved now, or null. */
  blocked: string | null;
  reloadBlocked: string | null;
  /** The cut on review in the player, which can be off screen on a phone. */
  audition: CutAudition | null;
  /** Called directly from the press, so the browser accepts it as permission to play sound. */
  onPreview: (cut: AuditionCut) => void;
  onStopPreview: () => void;
  onSelectClip: (clipId: string) => void;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const [confirming, setConfirming] = useState(false);
  const applyHintId = useId();
  const region = useRef<HTMLElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const focused = useRef<Element | null>(null);
  const { state, issue, outcome, selected, saving, history } = review;
  const cuts = state.kind === "ready" ? state.proposal.cuts : [];
  const clip = clipLabel ?? "";
  usePanelDraft(canEdit && selected.length !== cuts.length);

  // A new proposal can drop the row that stops the preview, so the preview stops with it.
  const orphaned = audition !== null && !cuts.some((cut) => cut.id === audition.cutId);
  useEffect(() => {
    if (orphaned) onStopPreview();
  }, [orphaned]);

  // A finished save or a refresh can remove the button that started it. Keep focus in the panel.
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) region.current?.focus();
  });

  const problem = issue ?? (state.kind === "stale" || state.kind === "failed" ? state : null);
  const stale = problem?.kind === "stale";
  const problemText = !problem
    ? null
    : problem.kind === "failed"
      ? localizeEditorError(problem.message, language)
      : issue?.action === "undo"
        ? copyText("This edit can no longer be undone. Refresh to see the current timeline.")
        : issue
          ? copyText(
              "Nothing was removed, because the timeline or its analysis changed. Refresh to review the current silences.",
            )
          : copyText(
              "The timeline or its analysis changed. Refresh to review the current silences.",
            );
  const failure = audition && !orphaned && !runs(audition.status) ? audition : null;
  const newest = useNewestEvent(review);
  const status = useAnnouncement(
    newest,
    outcome && newest === outcome
      ? outcomeText(outcome, copyText)
      : proposalText(state, clip, copyText),
    language,
  );
  const alert = useAnnouncement(
    problem ?? failure,
    problemText ?? (failure && auditionText(failure.status, copyText)),
    language,
  );

  if (mode === "demo" || !review.available)
    return (
      <p className={panelNote}>
        {mode === "demo"
          ? copyText("The demo has no measured silence. Review silences in your own projects.")
          : copyText("Silence review is not available here.")}
      </p>
    );
  if (clipLabel === null)
    return <p className={panelNote}>{copyText("Open a timeline to review its silences.")}</p>;

  const total = seconds(String(selected.reduce((sum, cut) => sum + spanUs(cut.timeline), 0n)));
  const summary = copyText("Selected: {selected} of {count} · {duration} s", {
    selected: selected.length,
    count: cuts.length,
    duration: total,
  });
  const chosen = new Set(selected.map((cut) => cut.id));
  const applyHint =
    blocked ?? (selected.length ? null : copyText("Select at least one cut to remove."));
  const applyUnavailable = Boolean(applyHint) || saving !== null;
  const undoUnavailable = Boolean(blocked) || saving !== null;
  const undo = (commandId: string) => void review.undo(commandId);

  return (
    <section
      ref={region}
      tabIndex={-1}
      aria-label={copyText("Silence review")}
      aria-busy={saving !== null || review.refreshing || undefined}
      className="grid min-w-0 content-start gap-ui-12"
      onFocus={(event) => {
        // React also bubbles focus from the dialog, which is outside this element.
        if (region.current?.contains(event.target)) focused.current = event.target;
      }}
      onBlur={() => {
        focused.current = null;
      }}
    >
      <p role="status" className="sr-only" lang={language}>
        {status ?? ""}
      </p>
      <p aria-live="polite" className="sr-only" lang={language}>
        {audition?.status === "loading" ? auditionText("loading", copyText) : ""}
      </p>
      {alert ? (
        <p role="alert" className="sr-only" lang={language}>
          {alert}
        </p>
      ) : null}
      <p className={panelNote}>
        {copyText(
          "Quiet speech or music can measure as silence. Listen to each cut before you remove it.",
        )}
        {canEdit
          ? null
          : ` ${copyText("You have view access, so you can listen but not remove anything.")}`}
      </p>

      {outcome ? (
        <Banner variant="success" title={outcomeText(outcome, copyText)}>
          {outcome.kind === "applied" ? (
            <>
              <p className="ui-caption">
                {copyText(
                  "The composition preview shows the edit without sound. Export to hear it.",
                )}
              </p>
              <div className="mt-ui-8 flex flex-wrap gap-ui-8 empty:hidden">
                {canEdit ? (
                  <Button
                    size="sm"
                    aria-disabled={undoUnavailable || undefined}
                    aria-describedby={blocked ? applyHintId : undefined}
                    onClick={() => {
                      if (!undoUnavailable) undo(outcome.commandId);
                    }}
                  >
                    {copyText("Undo")}
                  </Button>
                ) : null}
                {outcome.nextClipId && outcome.nextClipId !== review.clipId ? (
                  <Button size="sm" onClick={() => onSelectClip(outcome.nextClipId!)}>
                    {copyText("Review the next part")}
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}
        </Banner>
      ) : null}

      {problem ? (
        <Banner
          variant={stale ? "warning" : "error"}
          description={
            <bdi dir="auto" lang={contentLanguage(problemText ?? "")}>
              {problemText}
            </bdi>
          }
        >
          {issue?.kind === "failed" ? (
            // The confirmation keeps its identity, so repeating it cannot remove anything twice.
            <p className="ui-caption">
              {copyText("You can safely try again. The same edit is never applied twice.")}
            </p>
          ) : stale ? (
            <Button
              size="sm"
              className="mt-ui-8"
              aria-disabled={Boolean(reloadBlocked) || review.refreshing || undefined}
              onClick={() => {
                if (!reloadBlocked) void review.refresh();
              }}
            >
              {copyText("Refresh silences")}
            </Button>
          ) : (
            <Button size="sm" className="mt-ui-8" onClick={review.retry}>
              {copyText("Retry")}
            </Button>
          )}
        </Banner>
      ) : null}

      {!review.ready ? (
        <p className={panelNote}>{copyText("Select a clip that has a source video.")}</p>
      ) : stale ? null : (
        <>
          <Select
            label={copyText("Sound kept around speech")}
            value={review.paddingUs}
            disabled={saving !== null}
            onChange={(event) => review.setPaddingUs(event.target.value as SilencePaddingUs)}
          >
            {SILENCE_PADDING_US.map((value) => (
              <option key={value} value={value}>
                {copyText("{count} s", { count: seconds(value) })}
              </option>
            ))}
          </Select>
          {state.kind === "loading" ? (
            <p className={panelNote} aria-busy="true">
              {copyText("Looking for silences in {clip}…", { clip })}
            </p>
          ) : state.kind === "missing" ? (
            <Banner description={proposalText(state, clip, copyText)}>
              <Button size="sm" className="mt-ui-8" onClick={review.retry}>
                {copyText("Retry")}
              </Button>
            </Banner>
          ) : state.kind === "ready" && !cuts.length ? (
            <p className={panelNote}>{proposalText(state, clip, copyText)}</p>
          ) : state.kind === "ready" ? (
            <fieldset className={panelCard}>
              <legend className="sr-only">{copyText("Proposed cuts in {clip}", { clip })}</legend>
              <p className="ui-label" aria-hidden="true">
                {copyText("Proposed cuts in {clip}", { clip })}
              </p>
              {canEdit ? (
                <Checkbox
                  label={copyText("Select all cuts")}
                  className="ps-0"
                  checked={selected.length === cuts.length}
                  mixed={selected.length > 0 && selected.length < cuts.length}
                  disabled={saving !== null}
                  onChange={() =>
                    review.select(
                      cuts.map((cut) => cut.id),
                      selected.length < cuts.length,
                    )
                  }
                />
              ) : null}
              <ul className="grid min-w-0">
                {cuts.map((cut, index) => (
                  <CutRow
                    key={cut.id}
                    cut={cut}
                    number={index + 1}
                    rate={rate}
                    selected={chosen.has(cut.id)}
                    disabled={saving !== null}
                    audition={audition?.cutId === cut.id ? audition.status : null}
                    onSelect={canEdit ? (value) => review.select([cut.id], value) : null}
                    onPreview={() =>
                      state.kind === "ready" && onPreview({ ...cut, clipId: state.proposal.clipId })
                    }
                    onStop={onStopPreview}
                  />
                ))}
              </ul>
              {state.proposal.remaining > 0 ? (
                <p className={panelNote}>
                  {copyText("Silences later in this clip, for the next review: {count}", {
                    count: state.proposal.remaining,
                  })}
                </p>
              ) : null}
              {canEdit ? (
                <div className="grid gap-ui-8 border-t border-border-default pt-ui-8">
                  <p className="ui-label">{summary}</p>
                  <Button
                    ref={remove}
                    size="md"
                    variant="primary"
                    aria-disabled={applyUnavailable || undefined}
                    aria-busy={saving === "apply" || undefined}
                    aria-describedby={applyHint ? applyHintId : undefined}
                    onClick={() => {
                      if (!applyUnavailable) setConfirming(true);
                    }}
                  >
                    {saving === "apply"
                      ? copyText("Removing silences…")
                      : copyText("Remove selected silences")}
                  </Button>
                </div>
              ) : null}
            </fieldset>
          ) : null}
        </>
      )}
      {canEdit && applyHint && (blocked || cuts.length) ? (
        <p id={applyHintId} className="ui-caption text-status-warning-text">
          {applyHint}
        </p>
      ) : null}

      <section aria-label={copyText("Silence edits")} className={panelCard}>
        <h3 className="ui-label">{copyText("Silence edits")}</h3>
        {history === "loading" ? (
          <p className={panelNote} aria-busy="true">
            {copyText("Loading…")}
          </p>
        ) : history === "failed" ? (
          <div className="grid justify-items-start gap-ui-8">
            <p className="ui-caption text-status-danger-text">
              {copyText("The silence edits could not be loaded.")}
            </p>
            <Button size="sm" onClick={review.retry}>
              {copyText("Retry")}
            </Button>
          </div>
        ) : history.length === 0 ? (
          <p className={panelNote}>{copyText("No silences were removed on this timeline yet.")}</p>
        ) : (
          <ul className="grid min-w-0">
            {history.map((receipt) => (
              <HistoryRow
                key={receipt.id}
                receipt={receipt}
                unavailable={undoUnavailable}
                describedBy={blocked ? applyHintId : undefined}
                onUndo={
                  canEdit &&
                  receipt.undoable &&
                  // The message above already offers it.
                  !(outcome?.kind === "applied" && outcome.commandId === receipt.id)
                    ? () => undo(receipt.id)
                    : null
                }
              />
            ))}
          </ul>
        )}
      </section>

      <Dialog
        title={copyText("Remove the selected silences?")}
        description={`${summary}. ${copyText(
          "Everything after a cut moves earlier on every track. You can undo this until the timeline changes again.",
        )}`}
        open={confirming}
        onOpenChange={setConfirming}
        // A fast answer removes the button before the dialog gives focus back.
        restoreFocus={() => (remove.current ?? region.current)?.focus()}
        variant="default"
        closeLabel={copyText("Close")}
        cancelLabel={copyText("Keep reviewing")}
        confirm={{
          label: copyText("Remove silences"),
          disabled: applyUnavailable,
          onConfirm: () => void review.apply(),
        }}
      />
    </section>
  );
}
