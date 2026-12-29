"use client";

import { useEffect, useRef, useState } from "react";
import type { EditorTimeline } from "../../editor-contract";
import type { ApiResult } from "../../project-contract";
import {
  DEFAULT_SILENCE_PADDING_US,
  type SilenceConfirmation,
  type SilencePaddingUs,
  type SilenceProposal,
  type SilenceReceipt,
  type SilenceReviewApi,
} from "../../silence-contract";
import type { SilenceConflictCode } from "../../silence-conflict";
import { requestIdentity } from "../caption-controls";
import { videoClips } from "./track-model";

/** Why a proposal cannot exist yet. The timeline itself is current. */
type MissingAnalysis = Extract<
  SilenceConflictCode,
  "analysis_unavailable" | "silence_not_measured" | "transcript_unavailable"
>;
const isMissingAnalysis = (code: SilenceConflictCode | undefined): code is MissingAnalysis =>
  code === "analysis_unavailable" ||
  code === "silence_not_measured" ||
  code === "transcript_unavailable";

export type SilenceReviewState =
  | { kind: "loading" }
  | { kind: "ready"; proposal: SilenceProposal }
  /** The saved timeline or its analysis is not the one on screen. Refresh reads both again. */
  | { kind: "stale" }
  | { kind: "missing"; code: MissingAnalysis }
  | { kind: "failed"; message: string };

export type SilenceIssue = { action: "apply" | "undo" } & (
  { kind: "stale" } | { kind: "failed"; message: string }
);

export type SilenceOutcome = { stateSha256: string } & (
  | { kind: "undone" }
  | {
      kind: "applied";
      commandId: string;
      cutCount: number;
      removedUs: string;
      /** The last piece of the reviewed clip, when it still holds silences to review. */
      nextClipId: string | null;
    }
);

const denied = (status: number) => status === 401 || status === 403 || status === 404;

function reviewState(
  result: ApiResult<SilenceProposal>,
  shownSha256: string | undefined,
): SilenceReviewState {
  if (result.ok)
    return result.data.stateSha256 === shownSha256
      ? { kind: "ready", proposal: result.data }
      : { kind: "stale" };
  if (result.status === 409 && isMissingAnalysis(result.code))
    return { kind: "missing", code: result.code };
  // Every other conflict, with or without a code. A 400 means that the clip is gone.
  if (result.status === 409 || result.status === 400) return { kind: "stale" };
  return { kind: "failed", message: result.message };
}

/**
 * One creator review of the silences of the selected clip. It reads a proposal for exactly the
 * saved state on screen, keeps the creator's selection, and sends back only the selected IDs with
 * the pins of that proposal. It never derives a cut or a time itself, and applies nothing unless
 * `apply` is called.
 */
export function useSilenceReview({
  api,
  projectId,
  stored,
  clipId,
  open,
  run,
  reload,
  onSaved,
  onDenied,
}: {
  api: SilenceReviewApi | null;
  projectId: string;
  stored: EditorTimeline | null;
  /** The selected clip, or null when it has no source media. */
  clipId: string | null;
  /** The panel is on screen. Nothing is requested otherwise. */
  open: boolean;
  /** Runs a save under the editor's guard and lock. Resolves to null when it was refused. */
  run: <T>(action: (signal: AbortSignal) => Promise<T>) => Promise<T | null>;
  reload: () => Promise<void>;
  onSaved: (next: EditorTimeline) => void;
  onDenied: (message: string) => void;
}) {
  const [paddingUs, setPaddingUs] = useState<SilencePaddingUs>(DEFAULT_SILENCE_PADDING_US);
  const [refreshCount, setRefreshCount] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [answer, setAnswer] = useState<{ key: string; state: SilenceReviewState } | null>(null);
  const [receipts, setReceipts] = useState<{
    key: string;
    result: readonly SilenceReceipt[] | "failed";
  } | null>(null);
  // IDs are unique to a proposal, so a new proposal starts with every cut selected.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState<"apply" | "undo" | null>(null);
  const [issue, setIssue] = useState<{ key: string; value: SilenceIssue } | null>(null);
  const [outcome, setOutcome] = useState<SilenceOutcome | null>(null);
  const locked = useRef(false);
  /** The identity of an unanswered confirmation. Repeating the same one cannot cut twice. */
  const attempt = useRef<{ content: string; requestId: string } | null>(null);
  const handlers = useRef({ onDenied });
  handlers.current = { onDenied };

  const timelineId = stored?.timeline.id;
  const shownSha256 = stored?.stateSha256;
  const listKey = open && api && timelineId ? `${timelineId}/${shownSha256}/${refreshCount}` : null;
  const key = listKey && clipId ? `${listKey}/${clipId}/${paddingUs}` : null;

  useEffect(() => {
    if (!key || !api || !timelineId || !clipId) return;
    const controller = new AbortController();
    void api.propose(projectId, timelineId, clipId, paddingUs, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setAnswer({ key, state: reviewState(result, shownSha256) });
      if (!result.ok && denied(result.status)) handlers.current.onDenied(result.message);
    });
    return () => controller.abort();
  }, [api, projectId, timelineId, clipId, paddingUs, shownSha256, key]);

  useEffect(() => {
    if (!listKey || !api || !timelineId) return;
    const controller = new AbortController();
    void api.history(projectId, timelineId, controller.signal).then((result) => {
      if (!controller.signal.aborted)
        setReceipts({ key: listKey, result: result.ok ? result.data : "failed" });
    });
    return () => controller.abort();
  }, [api, projectId, timelineId, listKey]);

  const state: SilenceReviewState =
    answer && answer.key === key ? answer.state : { kind: "loading" };
  const proposal = state.kind === "ready" ? state.proposal : null;
  const selected = proposal?.cuts.filter((cut) => !excluded.has(cut.id)) ?? [];

  function select(ids: readonly string[], chosen: boolean) {
    setExcluded((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (chosen) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  /** Runs one save at a time. A second activation while one is pending does nothing. */
  async function save<T extends EditorTimeline>(
    action: "apply" | "undo",
    basis: string | null,
    send: (signal: AbortSignal) => Promise<ApiResult<T>>,
    done: (data: T) => SilenceOutcome,
  ) {
    if (locked.current || !basis) return;
    locked.current = true;
    try {
      await run(async (signal) => {
        setSaving(action);
        setIssue(null);
        const result = await send(signal);
        if (signal.aborted) return;
        // Only a missing answer leaves the confirmation open for an identical repeat.
        if (result.ok || result.status === 409) attempt.current = null;
        if (result.ok) {
          setOutcome(done(result.data));
          onSaved({ timeline: result.data.timeline, stateSha256: result.data.stateSha256 });
          // An unchanged hash would otherwise keep the previous answers.
          setRefreshCount((count) => count + 1);
          return;
        }
        setIssue({
          key: basis,
          value:
            result.status === 409 || result.status === 400
              ? { action, kind: "stale" }
              : { action, kind: "failed", message: result.message },
        });
        if (denied(result.status)) handlers.current.onDenied(result.message);
      });
    } finally {
      locked.current = false;
      setSaving(null);
    }
  }

  function apply() {
    if (!api || !stored || !proposal || !selected.length) return Promise.resolve();
    const content: Omit<SilenceConfirmation, "requestId"> = {
      stateSha256: proposal.stateSha256,
      analysisSha256: proposal.analysisSha256,
      clipId: proposal.clipId,
      paddingUs: proposal.paddingUs,
      confirmedIds: selected.map((cut) => cut.id),
    };
    const same = JSON.stringify(content);
    if (attempt.current?.content !== same)
      attempt.current = { content: same, requestId: requestIdentity() };
    const { requestId } = attempt.current;
    const before = videoClips(stored);
    const source = before.find((clip) => clip.id === proposal.clipId)?.sourceId;
    return save(
      "apply",
      key,
      (signal) => api.apply(projectId, stored.timeline.id, { requestId, ...content }, signal),
      (data) => ({
        kind: "applied",
        stateSha256: data.stateSha256,
        commandId: data.commandId,
        cutCount: data.cutCount,
        removedUs: data.removedUs,
        nextClipId:
          proposal.remaining > 0
            ? (videoClips(data)
                .filter(
                  ({ id, sourceId }) =>
                    sourceId === source && !before.some((clip) => clip.id === id),
                )
                .at(-1)?.id ?? null)
            : null,
      }),
    );
  }

  function undo(commandId: string) {
    if (!api || !stored) return Promise.resolve();
    return save(
      "undo",
      listKey,
      (signal) => api.undo(projectId, stored.timeline.id, commandId, stored.stateSha256, signal),
      (data) => ({ kind: "undone", stateSha256: data.stateSha256 }),
    );
  }

  /** Reads the saved timeline, then proposes again for what is saved now. */
  async function refresh() {
    if (refreshing || locked.current) return;
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
      setRefreshCount((count) => count + 1);
    }
  }

  return {
    available: api !== null,
    ready: Boolean(key),
    /** Changes with everything that asks for another proposal: state, clip, padding or a retry. */
    proposalKey: key,
    clipId,
    state,
    paddingUs,
    setPaddingUs,
    selected,
    select,
    saving,
    refreshing,
    issue: issue && (issue.key === key || issue.key === listKey) ? issue.value : null,
    outcome: outcome && outcome.stateSha256 === shownSha256 ? outcome : null,
    history:
      receipts && receipts.key === listKey ? receipts.result : listKey ? ("loading" as const) : [],
    apply,
    undo,
    refresh,
    /** Asks for the proposal and the history again. The timeline on screen stays. */
    retry: () => setRefreshCount((count) => count + 1),
  };
}

export type SilenceReview = ReturnType<typeof useSilenceReview>;
