import {
  acceptTraceParent,
  openSpan,
  recordHttpRequest,
  type OpenSpan,
  type TraceContext,
} from "@editagent/shared";
import { type AgentRenderTraces } from "../application/agent-runs.js";
import { boundActor } from "./actor.js";
import { serverRequestId } from "./correlation.js";

interface TracedRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly method?: string;
  readonly url?: string;
  /** Set by Express once a route has matched. */
  readonly route?: { readonly path?: unknown };
}

interface TracedResponse {
  readonly statusCode: number;
  getHeader(name: string): unknown;
  once(event: "close", listener: () => void): unknown;
}

type Handler = (request: TracedRequest, response: TracedResponse, next: () => void) => void;

/** A render request that names the trace of an agent run. Nothing has confirmed it yet. */
interface RenderClaim {
  readonly project: string;
  readonly parent: TraceContext;
  open(parent: TraceContext | undefined): OpenSpan;
}

/** Probes run every few seconds and would bury the requests of real users. */
const PROBES = new Set(["/health", "/ready"]);
const UNMATCHED = "unmatched";
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const RENDER_PATH = new RegExp(`^/projects/(${UUID})/timelines/${UUID}/render$`);
/** 5% of the 4 seconds that the agent worker gives its whole render request. */
const LOOKUP_DEADLINE_MS = 200;

/**
 * Opens the server span of a request and counts the request. Only the route pattern is
 * recorded, never the URL: a path or query can hold a file name or a signed value.
 *
 * Every request starts a trace of its own, whatever `traceparent` it sends. The one exception
 * is the render that an agent run asks for. `begin` runs first and opens no span for such a
 * request. `continueAgentRun` runs after authentication and opens it, in the trace that the
 * database holds for that run or in a new one. It waits at most LOOKUP_DEADLINE_MS for that
 * answer, and the span has its final parent before the render is admitted: the job takes its
 * trace from the span. The answer to the request is the same either way.
 */
export function traceRequests(renderTraces: AgentRenderTraces | undefined): {
  readonly begin: Handler;
  readonly continueAgentRun: Handler;
} {
  const claims = new WeakMap<object, RenderClaim>();
  return {
    begin(request, response, next) {
      if (PROBES.has(pathOf(request))) {
        next();
        return;
      }
      const method = methodOf(request);
      const started = performance.now();
      const requestId = serverRequestId(request);
      let span: OpenSpan | undefined;
      const open = (parent: TraceContext | undefined) =>
        (span ??= openSpan(method, {
          kind: "server",
          parent,
          attributes: {
            "http.request.method": method,
            ...(requestId === undefined ? {} : { "request.id": requestId }),
          },
        }));
      response.once("close", () => {
        const path = request.route?.path;
        const route = typeof path === "string" ? path : UNMATCHED;
        const status = response.statusCode;
        const stream = String(response.getHeader("content-type")).startsWith("text/event-stream");
        // A claim that authentication or CSRF refused has no span yet.
        const ended = open(undefined);
        ended.rename(`${method} ${route}`);
        ended.set({ "http.route": route, "http.response.status_code": status });
        ended.end();
        recordHttpRequest({
          method,
          route,
          status,
          ...(stream ? {} : { seconds: (performance.now() - started) / 1000 }),
        });
      });
      const claim = renderTraces === undefined ? undefined : claimedRender(request);
      if (claim === undefined) {
        open(undefined).run(next);
        return;
      }
      claims.set(request, { ...claim, open });
      next();
    },
    continueAgentRun(request, _response, next) {
      const claim = claims.get(request);
      if (claim === undefined || renderTraces === undefined) {
        next();
        return;
      }
      void confirmedParent(renderTraces, request, claim).then((parent) => {
        claim.open(parent).run(next);
      });
    },
  };
}

function claimedRender(request: TracedRequest): Omit<RenderClaim, "open"> | undefined {
  const project = request.method === "POST" ? RENDER_PATH.exec(pathOf(request))?.[1] : undefined;
  const parent = acceptTraceParent(request.headers["traceparent"]);
  return project === undefined || parent === undefined ? undefined : { project, parent };
}

/**
 * The claimed parent, if it is in the trace of a run of the signed-in caller that waits for
 * this project's render now. The trace comes from the database, so a caller can never bring
 * one. A failed or late lookup costs the link and not the request.
 */
async function confirmedParent(
  traces: AgentRenderTraces,
  request: object,
  { project, parent }: RenderClaim,
): Promise<TraceContext | undefined> {
  const actor = boundActor(request);
  if (actor === undefined) return undefined;
  const stored = await withinDeadline(() => traces.renderTraceParents(actor, project));
  return stored?.some((own) => traceIdOf(own) === traceIdOf(parent.traceparent))
    ? parent
    : undefined;
}

/**
 * The result of `lookup`, or undefined once it has failed or LOOKUP_DEADLINE_MS have passed.
 * Never rejects. A lookup that is still running is left behind; it has limits of its own.
 */
async function withinDeadline<T>(lookup: () => Promise<T>): Promise<T | undefined> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_DEADLINE_MS);
  });
  try {
    // The race also handles a rejection that comes after the deadline.
    const result = await Promise.race([lookup(), expired]);
    // After a blocked event loop, a late result can win the race against the timer.
    return performance.now() - started < LOOKUP_DEADLINE_MS ? result : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** `00-<trace id>-<span id>-<flags>` */
const traceIdOf = (traceparent: string) => traceparent.split("-")[1];

const pathOf = (request: TracedRequest) => (request.url ?? "/").split("?")[0] ?? "/";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function methodOf(request: TracedRequest): string {
  const method = request.method ?? "GET";
  return METHODS.has(method) ? method : "_OTHER";
}
