import { URL } from "node:url";

const steps = /** @type {const} */ ([
  "sign-up-page",
  "sign-up-email",
  "sign-up-password",
  "sign-up-submit",
  "signed-in-visible",
  "create-project-open",
  "create-project-name",
  "create-project-submit",
  "open-project",
  "upload-source",
  "inspection-completed",
  "media-library-edit-video-visible",
  "media-library-edit-video-href",
  "view-analysis",
  "wait-completed-analysis",
  "analysis-completed",
  "analysis-model-available",
  "analysis-model-name",
  "analysis-model-identity",
  "analysis-first-excerpt-words",
  "analysis-second-excerpt-words",
  "media-library-edit-video",
  "create-timeline-from-video",
  "editor-timeline-visible",
  "editor-timeline-id",
  "editor-timeline-initial-hash",
  "add-word-captions",
  "wait-saved-caption-blocks",
  "read-saved-caption",
  "saved-caption-hash-changed",
  "saved-caption-available",
  "saved-caption-font-size",
  "saved-caption-evidence-kind",
  "saved-caption-source",
  "saved-caption-word-tuples",
  "style-highlight-color",
  "style-post",
  "wait-highlight-style",
  "reload",
  "reloaded-highlight-style",
  "undo",
  "wait-undo-hash",
  "undo-highlight-style",
  "split-boundary",
  "split-time",
  "split",
  "split-clip-count",
  "read-split-timeline",
  "reload-split",
  "snapshot-check",
  "snapshot-caption-check",
  "saved-captions-screenshot",
  "open-render-dialog",
  "start-render",
  "wait-export-completed",
  "read-export-job-id",
  "open-export",
  "export-video-visible",
  "play-export",
  "wait-export-playback",
  "seek-export",
  "export-playback-screenshot",
  "download-trigger",
  "wait-download",
  "save-download",
  "download-check",
  "write-browser-result",
]);

/** @typedef {(typeof steps)[number]} CaptionStep */

const categories = [
  "timeout",
  "locator-not-found",
  "locator-ambiguous",
  "assertion-mismatch",
  "navigation",
  "http-status-4xx",
  "http-status-5xx",
  "page-error",
  "other",
];

const pagePaths = [
  "/",
  "/sign-up",
  "/sign-in",
  "/onboarding",
  "/welcome",
  "/projects/new",
  "/projects/:id",
  "/projects/:id/editor",
];

const requestRoutes = [
  ...pagePaths,
  "/auth/me",
  "/auth/register",
  "/auth/refresh",
  "/api/projects",
  "/api/projects/:id",
  "/api/projects/:id/jobs/events",
  "/api/projects/:id/media",
  "/api/projects/:id/media/:id",
  "/api/projects/:id/media/:id/analysis",
  "/api/projects/:id/media/:id/analysis/failures",
  "/api/projects/:id/media/:id/inspection-job",
  "/api/projects/:id/media/:id/preview",
  "/api/projects/:id/uploads",
  "/api/projects/:id/uploads/complete",
  "/api/projects/:id/uploads/multipart",
  "/api/projects/:id/uploads/multipart/:id",
  "/api/projects/:id/uploads/multipart/:id/complete",
  "/api/projects/:id/uploads/multipart/:id/parts/:part",
  "/api/projects/:id/uploads/multipart/:id/parts/:part/complete",
  "/api/projects/:id/editor",
  "/api/projects/:id/editor/:id",
  "/api/projects/:id/editor/:id/split",
  "/api/projects/:id/editor/:id/render",
  "/api/projects/:id/editor/:id/captions",
  "/api/projects/:id/editor/:id/captions/sources/:id",
  "/api/projects/:id/editor/:id/captions/history",
  "/api/projects/:id/editor/:id/captions/:id/style",
  "/api/projects/:id/editor/:id/captions/:id/undo",
  "/api/projects/:id/editor/exports/:id",
  "/api/projects/:id/editor/exports/:id/download",
];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {readonly string[]} allowed @param {unknown} value */
function fixedToken(allowed, value) {
  return allowed.find((token) => token === value) ?? "other";
}

/** @param {unknown} value */
function failedHttpStatus(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : "other";
}

/** @param {string} url @param {string | undefined} baseURL */
function sameOriginPath(url, baseURL) {
  if (!baseURL) return undefined;
  try {
    const base = new URL(baseURL);
    const parsed = new URL(url, base);
    if (parsed.origin === base.origin) return parsed.pathname;
  } catch {
    // Malformed URLs have no diagnostic path.
  }
}

/** @param {string} pathname */
function pathShape(pathname) {
  return pathname
    .split("/")
    .map((part, i, parts) => {
      if (uuid.test(part)) return ":id";
      if (parts[i - 1] === "parts" && /^\d+$/.test(part)) return ":part";
      return part;
    })
    .join("/");
}

/** @param {string} url @param {string | undefined} baseURL */
export function captionPagePath(url, baseURL) {
  const pathname = sameOriginPath(url, baseURL);
  return pathname === undefined ? "other" : fixedToken(pagePaths, pathShape(pathname));
}

/**
 * @param {string} url
 * @param {string | undefined} baseURL
 * @param {number} [status] Omitted for a request that failed without an HTTP response.
 */
export function captionFailedRequest(url, baseURL, status) {
  const httpStatus = failedHttpStatus(status);
  if (status !== undefined && httpStatus === "other") return undefined;
  const pathname = sameOriginPath(url, baseURL);
  if (pathname === undefined) return undefined;
  return { httpStatus, requestRoute: fixedToken(requestRoutes, pathShape(pathname)) };
}

/** @param {unknown} error @param {number | undefined} status @param {boolean} pageErrored */
export function captionFailureCategory(error, status, pageErrored) {
  // Only the timeline read's explicit HTTP assertion supplies a status here.
  const httpStatus = failedHttpStatus(status);
  if (typeof httpStatus === "number")
    return httpStatus < 500 ? "http-status-4xx" : "http-status-5xx";
  if (error instanceof Error) {
    const { message } = error;
    if (/(?:^|:\s)strict mode violation:/m.test(message)) return "locator-ambiguous";
    if (/^\s*Error: element\(s\) not found\s*$/m.test(message)) return "locator-not-found";
    if (error.name === "TimeoutError" || /^Timeout \d+ms exceeded/m.test(message)) return "timeout";
    if (/^page\.(?:goto|reload):/.test(message)) return "navigation";
    if ("matcherResult" in error || /^expect\(/.test(message)) return "assertion-mismatch";
  }
  return pageErrored ? "page-error" : "other";
}

/** @param {unknown} input */
export function sanitizeCaptionDiagnostics(input) {
  const record = /** @type {Record<string, unknown>} */ (
    input !== null && typeof input === "object" ? input : {}
  );
  return {
    lastStartedStep: fixedToken(steps, record.lastStartedStep),
    failedStep: fixedToken(steps, record.failedStep),
    failureCategory: fixedToken(categories, record.failureCategory),
    httpStatus: failedHttpStatus(record.httpStatus),
    requestRoute: fixedToken(requestRoutes, record.requestRoute),
    pagePath: fixedToken(pagePaths, record.pagePath),
  };
}
