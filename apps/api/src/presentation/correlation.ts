import {
  acceptCorrelationId,
  bindCorrelationId,
  CORRELATION_HEADER,
  createCorrelationId,
  currentCorrelationId,
  type JsonLogger,
  logWithCorrelation,
} from "@editagent/shared";

interface HeaderRequest {
  headers: Record<string, string | string[] | undefined>;
  method?: string;
  url?: string;
  originalUrl?: string;
}

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

const requestIds = new WeakMap<object, string>();

/** The id that this API gave the request. A caller cannot choose it, so telemetry may export it. */
export function serverRequestId(request: object): string | undefined {
  return requestIds.get(request);
}

/**
 * Binds the web app's request id, or a generated one, for the rest of this request. The log line
 * has both that id and the server's own, so it leads from an exported span to the other lines.
 */
export function bindRequestCorrelation(
  logger: JsonLogger,
): (request: HeaderRequest, response: HeaderResponse, next: () => void) => void {
  return (request, response, next) => {
    const raw = request.headers[CORRELATION_HEADER];
    const incoming = Array.isArray(raw) ? raw[0] : raw;
    const requestId = createCorrelationId();
    const correlationId = acceptCorrelationId(incoming) ?? requestId;
    requestIds.set(request, requestId);
    response.setHeader(CORRELATION_HEADER, correlationId);
    bindCorrelationId(correlationId);
    logWithCorrelation(logger, correlationId, "request.received", {
      requestId,
      method: request.method ?? "GET",
      path: (request.originalUrl ?? request.url ?? "/").split("?")[0] ?? "/",
    });
    next();
  };
}

export function requestCorrelationId(): string {
  return currentCorrelationId() ?? createCorrelationId();
}
