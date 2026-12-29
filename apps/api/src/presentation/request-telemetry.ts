import {
  acceptTraceContext,
  CORRELATION_HEADER,
  openSpan,
  recordHttpRequest,
} from "@editagent/shared";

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

/** Probes run every few seconds and would bury the requests of real users. */
const PROBES = new Set(["/health", "/ready"]);
const UNMATCHED = "unmatched";

/**
 * Opens the server span of a request and counts the request. Only the route pattern is
 * recorded, never the URL: a path or query can hold a file name or a signed value.
 */
export function traceRequests(options: {
  /** True only where every caller is an internal service. */
  readonly trustTraceparent: boolean;
}): (request: TracedRequest, response: TracedResponse, next: () => void) => void {
  return (request, response, next) => {
    if (PROBES.has((request.url ?? "/").split("?")[0] ?? "/")) {
      next();
      return;
    }
    const method = methodOf(request);
    const started = performance.now();
    const correlationId = response.getHeader(CORRELATION_HEADER);
    const span = openSpan(method, {
      kind: "server",
      parent: options.trustTraceparent ? acceptTraceContext(request.headers) : undefined,
      attributes: {
        "http.request.method": method,
        ...(typeof correlationId === "string" ? { "correlation.id": correlationId } : {}),
      },
    });
    response.once("close", () => {
      const path = request.route?.path;
      const route = typeof path === "string" ? path : UNMATCHED;
      const status = response.statusCode;
      const stream = String(response.getHeader("content-type")).startsWith("text/event-stream");
      span.rename(`${method} ${route}`);
      span.set({ "http.route": route, "http.response.status_code": status });
      span.end();
      recordHttpRequest({
        method,
        route,
        status,
        ...(stream ? {} : { seconds: (performance.now() - started) / 1000 }),
      });
    });
    span.run(next);
  };
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function methodOf(request: TracedRequest): string {
  const method = request.method ?? "GET";
  return METHODS.has(method) ? method : "_OTHER";
}
