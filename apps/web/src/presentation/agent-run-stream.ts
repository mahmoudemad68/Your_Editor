import type { AgentRunEvent, AgentRunEventStream } from "../agent-run-contract";
import { JOB_RECONNECT_BACKOFF_MS, wait } from "./job-event-stream";
import { sessionClient, type SessionClient } from "./session-client";
import { SseParser } from "./sse-parser";

/** The API bounds one stored event to 16 KiB of JSON. */
const MAX_FRAME = 20_000;
const TERMINAL: readonly AgentRunEvent["state"][] = ["Completed", "Failed", "Cancelled"];

/**
 * Follows one run's durable events. The API ends each stream after two minutes and never ends it
 * for a finished run, so this reconnects from the last applied event and stops at the terminal one.
 */
export function createAgentRunEventStream(
  session: Pick<SessionClient, "authenticatedFetch" | "subscribe" | "getSnapshot"> = sessionClient,
  backoff: readonly number[] = JOB_RECONNECT_BACKOFF_MS,
): AgentRunEventStream {
  return {
    subscribe(projectId, runId, listener) {
      const abort = new AbortController();
      const { signal } = abort;
      const url = `/api/projects/${encodeURIComponent(projectId)}/agent-runs/${encodeURIComponent(runId)}/events`;

      async function run() {
        // Loaded on demand so the schema validators are not part of every live page.
        const { AgentStepEventSchema } = await import("@editagent/schemas");
        let cursor: string | undefined;
        let sequence = 0;
        let failures = 0;
        let finished = false;
        while (!signal.aborted && session.getSnapshot().status !== "unauthenticated") {
          let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
          try {
            const response = await session.authenticatedFetch(url, {
              signal,
              headers: {
                accept: "text/event-stream",
                ...(cursor === undefined ? {} : { "last-event-id": cursor }),
              },
            });
            if ([400, 401, 403, 404].includes(response.status)) {
              await response.body?.cancel();
              break;
            }
            if (
              !response.ok ||
              !response.body ||
              !response.headers.get("content-type")?.startsWith("text/event-stream")
            ) {
              await response.body?.cancel();
              throw new Error("Stream unavailable.");
            }
            if (signal.aborted) return;
            listener.connection("open");
            const parser = new SseParser((frame) => {
              if (frame.event !== "agent-step" || signal.aborted || finished) return;
              const event = parseEvent(frame.data, runId, AgentStepEventSchema);
              if (!event || event.sequence <= sequence) return;
              failures = 0;
              sequence = event.sequence;
              cursor = `${event.sequence}.${event.id}`;
              finished = TERMINAL.includes(event.state);
              listener.event(event);
            }, MAX_FRAME);
            reader = response.body.getReader();
            const decoder = new TextDecoder();
            while (!signal.aborted && !finished) {
              const chunk = await reader.read();
              if (chunk.done) {
                parser.feed(decoder.decode());
                parser.end();
                break;
              }
              parser.feed(decoder.decode(chunk.value, { stream: true }));
            }
          } catch {
            // A dropped stream loses nothing: the next connection resumes after `cursor`.
          } finally {
            await reader?.cancel().catch(() => {});
            reader?.releaseLock();
          }
          if (finished || signal.aborted) return;
          listener.connection("reconnecting");
          await wait(backoff[Math.min(failures++, backoff.length - 1)]!, signal);
        }
        if (!signal.aborted) listener.connection("closed");
      }

      const unsubscribe = session.subscribe(() => {
        if (session.getSnapshot().status !== "unauthenticated" || signal.aborted) return;
        abort.abort();
        listener.connection("closed");
      });
      void run()
        .catch(() => {
          if (!signal.aborted) listener.connection("closed");
        })
        .finally(unsubscribe);
      return () => {
        abort.abort();
        unsubscribe();
      };
    },
  };
}

function parseEvent(
  data: string,
  runId: string,
  schema: {
    safeParse(value: unknown): { success: true; data: AgentRunEvent } | { success: false };
  },
): AgentRunEvent | null {
  try {
    const result = schema.safeParse(JSON.parse(data));
    return result.success && result.data.runId === runId ? result.data : null;
  } catch {
    return null;
  }
}

export const agentRunEvents = createAgentRunEventStream();
