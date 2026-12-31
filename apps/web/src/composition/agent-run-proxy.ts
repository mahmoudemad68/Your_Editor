import { AgentRunListV1Schema, AgentRunSchema, RunTargetSchema } from "@editagent/schemas";
import type { AgentRunPage, AgentRunRecord } from "../agent-run-contract";
import { proxyError, type ProxyError } from "../contracts/proxy-errors";
import { loadWebConfig } from "../infrastructure/config";
import { forwarded, proxyEventStream } from "./job-proxy";

// Lowercase only: the API compares identifiers in canonical form.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const IDEMPOTENCY_KEY = /^[a-zA-Z0-9_-]{16,96}$/;
const EVENT_CURSOR = /^[1-9][0-9]{0,2}\.[0-9a-f-]{36}$/;
const MAX_BODY_BYTES = 1024;
const headers = { "cache-control": "private, no-store" };

const failure = (status: number, message: ProxyError) =>
  Response.json({ ok: false, status, message }, { status, headers });

const isRunId = (value: string) => value.length === 36 && UUID.test(value);

/** Exactly the fields the API admits. Anything else, including a prompt, is refused here. */
async function admissionBody(request: Request): Promise<string | null> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const {
    idempotencyKey,
    timelineId,
    stateSha256,
    targetPlatform,
    targetDurationUs,
    targetMusicMood,
    targetBroll: broll,
    ...rest
  } = body as Record<string, unknown>;
  // As in the API: `false` is the same as no field.
  const targetBroll = broll === false ? undefined : broll;
  if (Object.keys(rest).length > 0) return null;
  if (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(idempotencyKey)) return null;
  const targeted = [targetPlatform, targetDurationUs, targetMusicMood, targetBroll].some(
    (v) => v !== undefined,
  );
  if (timelineId === undefined && stateSha256 === undefined && !targeted)
    return JSON.stringify({ idempotencyKey });
  if (typeof timelineId !== "string" || !isRunId(timelineId)) return null;
  if (typeof stateSha256 !== "string" || !SHA256.test(stateSha256)) return null;
  if (!targeted) return JSON.stringify({ idempotencyKey, timelineId, stateSha256 });
  const target = RunTargetSchema.safeParse({
    platform: targetPlatform,
    durationUs: targetDurationUs,
    musicMood: targetMusicMood,
    broll: targetBroll,
  });
  return target.success
    ? JSON.stringify({
        idempotencyKey,
        timelineId,
        stateSha256,
        targetPlatform,
        targetDurationUs,
        targetMusicMood,
        targetBroll,
      })
    : null;
}

async function forward<T>(
  request: Request,
  path: string,
  body: string | undefined,
  parse: (value: unknown) => T | null,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    const sent = forwarded(request);
    if (body !== undefined) sent.set("content-type", "application/json");
    const response = await fetchImpl(`${loadWebConfig().apiBaseUrl}${path}`, {
      method: request.method,
      headers: sent,
      ...(body === undefined ? {} : { body }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    });
    const { status } = response;
    if (!response.ok) {
      await response.body?.cancel();
      return failure(
        status,
        status === 409
          ? proxyError.AGENT_RUN_CONFLICT
          : status === 403
            ? proxyError.AGENT_RUN_ROLE
            : status === 401 || status === 404
              ? proxyError.AGENT_RUN_ACCESS
              : status === 400
                ? proxyError.AGENT_RUN_INVALID
                : proxyError.AGENT_RUN_REQUEST_FAILED,
      );
    }
    const data = parse(await response.json());
    if (data === null) return failure(502, proxyError.AGENT_RUN_REQUEST_FAILED);
    return Response.json({ ok: true, data }, { headers });
  } catch {
    return failure(502, proxyError.AGENT_RUN_REQUEST_FAILED);
  }
}

const parseRun =
  (project: string, runId?: string) =>
  (value: unknown): AgentRunRecord | null => {
    const result = AgentRunSchema.safeParse(value);
    return result.success &&
      result.data.projectId === project &&
      (runId === undefined || result.data.id === runId)
      ? result.data
      : null;
  };

const parsePage =
  (project: string) =>
  (value: unknown): AgentRunPage | null => {
    const result = AgentRunListV1Schema.safeParse(value);
    return result.success && result.data.runs.every((run) => run.projectId === project)
      ? result.data
      : null;
  };

/** `GET` lists the project's runs, optionally those `before` a run; `POST` starts one. */
export async function proxyAgentRuns(
  request: Request,
  project: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!isRunId(project)) return failure(400, proxyError.AGENT_RUN_INVALID);
  const path = `/projects/${project}/agent-runs`;
  if (request.method !== "POST") {
    const before = new URL(request.url).searchParams.get("before");
    if (before !== null && !isRunId(before)) return failure(400, proxyError.AGENT_RUN_INVALID);
    return forward(
      request,
      before === null ? path : `${path}?before=${before}`,
      undefined,
      parsePage(project),
      fetchImpl,
    );
  }
  const body = await admissionBody(request).catch(() => null);
  if (body === null) return failure(400, proxyError.AGENT_RUN_INVALID);
  return forward(request, path, body, parseRun(project), fetchImpl);
}

/** `GET` reads one run; `POST` (the cancel route) cancels it. Neither forwards a browser body. */
export async function proxyAgentRun(
  request: Request,
  project: string,
  runId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!isRunId(project) || !isRunId(runId)) return failure(400, proxyError.AGENT_RUN_INVALID);
  const path = `/projects/${project}/agent-runs/${runId}`;
  const cancel = request.method === "POST";
  return forward(
    request,
    cancel ? `${path}/cancel` : path,
    cancel ? "{}" : undefined,
    parseRun(project, runId),
    fetchImpl,
  );
}

/** Event stream of one run. `Last-Event-ID` resumes after an event the browser already applied. */
export async function proxyAgentRunEvents(
  request: Request,
  project: string,
  runId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const cursor = request.headers.get("last-event-id");
  if (!isRunId(project) || !isRunId(runId) || (cursor !== null && !EVENT_CURSOR.test(cursor)))
    return new Response(null, { status: 400, headers });
  const sent = forwarded(request);
  if (cursor !== null) sent.set("last-event-id", cursor);
  return proxyEventStream(
    request,
    `/projects/${project}/agent-runs/${runId}/events`,
    sent,
    fetchImpl,
  );
}
