import { isDemoIdentifier, isUuidV7 } from "../contracts/identifiers";
import { type projectErrorMessages, projectErrorMessage } from "../contracts/proxy-errors";
import { loadWebConfig } from "../infrastructure/config";
import { holdsRange, speechSamples } from "../speech-slice";
import { correlationIdFromRequest } from "./project-actions";

const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const TIMEOUT_MS = 20_000;

const FAILURES: Readonly<Record<number, keyof typeof projectErrorMessages>> = {
  401: "PROJECT_SIGN_IN_REQUIRED",
  404: "PROJECT_NOT_FOUND",
  429: "SPEECH_LIMITED",
  502: "OBJECT_STORAGE_UNAVAILABLE",
};

/**
 * Passes one range of a source's speech through. The browser names a Project, a MediaAsset and two
 * times; it cannot name an object, and it gets no link to one. The API authorizes every request.
 */
export async function proxySpeech(
  request: Request,
  project: string,
  media: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const fail = (
    status: number,
    code: keyof typeof projectErrorMessages,
    more: Record<string, string> = {},
  ) =>
    Response.json(
      { ok: false, status, code, message: projectErrorMessage(code) },
      { status, headers: { ...headers, ...more } },
    );
  if (isDemoIdentifier(project) || isDemoIdentifier(media)) return fail(404, "PROJECT_NOT_FOUND");
  const query = new URL(request.url).searchParams;
  const range = { startUs: query.get("startUs") ?? "", endUs: query.get("endUs") ?? "" };
  const due = speechSamples(range);
  if (!isUuidV7(project) || !isUuidV7(media) || !due) return fail(400, "PROJECT_REQUEST_FAILED");

  const forwarded = new Headers({ "x-request-id": correlationIdFromRequest(request) });
  const cookie = request.headers.get("cookie");
  if (cookie !== null) forwarded.set("cookie", cookie);
  try {
    const response = await fetchImpl(
      `${loadWebConfig().apiBaseUrl}/projects/${project.toLowerCase()}/media/${media.toLowerCase()}/speech?${new URLSearchParams(range)}`,
      {
        headers: forwarded,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      },
    );
    const length = Number(response.headers.get("content-length"));
    if (
      response.status === 200 &&
      response.body &&
      response.headers.get("content-type") === "audio/wav" &&
      holdsRange(length, due.samples)
    )
      return new Response(response.body, {
        headers: { ...headers, "content-type": "audio/wav", "content-length": String(length) },
      });
    await response.body?.cancel();
    const wait = response.headers.get("retry-after");
    if (response.status === 429 && wait !== null && /^[1-9][0-9]{0,2}$/.test(wait))
      return fail(429, "SPEECH_LIMITED", { "retry-after": wait });
    return response.ok
      ? fail(502, "PROJECT_SERVICE_UNAVAILABLE")
      : fail(
          response.status,
          FAILURES[response.status] ??
            (response.status < 500 ? "PROJECT_REQUEST_FAILED" : "PROJECT_SERVICE_UNAVAILABLE"),
        );
  } catch {
    return fail(502, "PROJECT_SERVICE_UNREACHABLE");
  }
}
