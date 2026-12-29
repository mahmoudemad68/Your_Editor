import { type FontFailure, isFontRejection } from "../contracts/fonts-port";
import { isUuidV7 } from "../contracts/identifiers";
import { loadWebConfig } from "../infrastructure/config";
import { boundedJson } from "./editor-proxy";
import { correlationIdFromRequest } from "./project-actions";

const headers = { "cache-control": "private, no-store" };
/** 256 selected fonts with every hint need about 30 KB. */
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
/** The API waits up to 30 seconds for a place, then reads and validates the font. */
const VALIDATION_TIMEOUT_MS = 60_000;

const FAILURES: Readonly<Record<number, FontFailure["code"]>> = {
  400: "invalid_request",
  401: "sign_in",
  403: "forbidden",
  404: "not_found",
  409: "upload_mismatch",
  429: "rate_limited",
  502: "storage_unavailable",
  503: "busy",
};

function upstreamPath(method: string, parts: readonly string[]): string | null {
  const route = `${method} ${parts.join("/")}`;
  if (route === "GET ") return "";
  if (["POST uploads", "POST uploads/complete", "GET selection", "PUT selection"].includes(route))
    return `/${parts.join("/")}`;
  const [font, action, ...rest] = parts;
  if (method === "GET" && action === "file" && rest.length === 0 && font !== undefined)
    if (isUuidV7(font) || /^[a-z][a-z-]{1,31}$/.test(font)) return `/${font}/file`;
  return null;
}

/** Fixed font routes only. The browser cannot choose an upstream path, and sees codes, not text. */
export async function proxyFonts(
  request: Request,
  project: string,
  parts: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const fail = (status: number, code: FontFailure["code"], retryAfterSeconds?: number) =>
    Response.json(
      { ok: false, status, code, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) },
      { status, headers },
    );
  const path = isUuidV7(project) ? upstreamPath(request.method, parts) : null;
  if (path === null) return fail(400, "invalid_request");

  const forwarded = new Headers({ "x-request-id": correlationIdFromRequest(request) });
  for (const name of ["cookie", "x-editagent-csrf"]) {
    const value = request.headers.get(name);
    if (value !== null) forwarded.set(name, value);
  }
  let body: string | undefined;
  if (request.method !== "GET") {
    try {
      body = JSON.stringify(await boundedJson(request.body, MAX_BODY_BYTES));
    } catch {
      return fail(400, "invalid_request");
    }
    forwarded.set("content-type", "application/json");
  }
  try {
    const response = await fetchImpl(
      `${loadWebConfig().apiBaseUrl}/projects/${project.toLowerCase()}/fonts${path}`,
      {
        method: request.method,
        headers: forwarded,
        ...(body === undefined ? {} : { body }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          request.signal,
          AbortSignal.timeout(path === "/uploads/complete" ? VALIDATION_TIMEOUT_MS : TIMEOUT_MS),
        ]),
      },
    );
    const answer = (await boundedJson(response.body, MAX_ANSWER_BYTES).catch(() => null)) as {
      code?: unknown;
    } | null;
    if (response.ok)
      return answer === null
        ? fail(502, "unavailable")
        : Response.json({ ok: true, data: answer }, { headers });
    if (response.status === 422 && isFontRejection(answer?.code)) return fail(422, answer.code);
    const seconds = Number(response.headers.get("retry-after"));
    return fail(
      response.status,
      FAILURES[response.status] ?? "unavailable",
      Number.isInteger(seconds) && seconds > 0 ? seconds : undefined,
    );
  } catch {
    return fail(502, "unavailable");
  }
}
