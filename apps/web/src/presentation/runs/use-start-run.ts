"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRunAdmission, AgentRunTarget } from "../../agent-run-contract";
import { useMessages } from "../i18n";
import { useWorkspace } from "../workspace/workspace-provider";
import { runRequestError } from "./live-run-copy";

/**
 * Starts a run and opens it. With a timeline, the run is bound to that timeline's current saved
 * state, and it can have a target. The idempotency key survives a failed attempt, so retrying an admission whose response was
 * lost opens the run that already exists instead of creating a second one.
 */
export function useStartRun(projectId: string, navigate: (path: string) => void) {
  const { agent, editor } = useWorkspace();
  const { language } = useMessages();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const admission = useRef<{ key: string; basis: string } | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );

  const start = useCallback(
    async (timelineId?: string, target?: AgentRunTarget) => {
      if (request.current || !agent.startRun) return;
      const controller = new AbortController();
      const { signal } = controller;
      request.current = controller;
      setStarting(true);
      setError(null);
      const fail = (outcome: Parameters<typeof runRequestError>[0]) => {
        if (!signal.aborted) setError(runRequestError(outcome, language));
      };
      try {
        let source: AgentRunAdmission["source"];
        if (timelineId) {
          const saved = await editor.read(projectId, timelineId, signal);
          if (signal.aborted) return;
          if (!saved.ok) return fail({ kind: "error", message: saved.message, retryable: true });
          source = {
            timelineId,
            stateSha256: saved.data.stateSha256,
            ...(target ? { target } : {}),
          };
        }
        // The key stands for the whole request, so another target is another run.
        const basis = source ? JSON.stringify(source) : "";
        if (admission.current?.basis !== basis)
          admission.current = { key: crypto.randomUUID(), basis };
        const outcome = await agent.startRun(
          projectId,
          { idempotencyKey: admission.current.key, ...(source ? { source } : {}) },
          { signal },
        );
        if (signal.aborted) return;
        if (outcome.kind !== "success") return fail(outcome);
        admission.current = null;
        navigate(`/projects/${encodeURIComponent(projectId)}/runs/${outcome.data.runId}`);
      } catch {
        fail({ kind: "error", message: "", retryable: true });
      } finally {
        if (request.current === controller) {
          request.current = null;
          setStarting(false);
        }
      }
    },
    [agent, editor, language, navigate, projectId],
  );
  return { start, starting, error };
}

export const openPath = (path: string) => window.location.assign(path);
