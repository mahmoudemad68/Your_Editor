/** Stable BFF failure identifiers. ApiResult ports also use these as message keys. */
export const proxyError = {
  EDITOR_CONFLICT: "EDITOR_CONFLICT",
  EDITOR_ACCESS: "EDITOR_ACCESS",
  EDITOR_INVALID_EDIT: "EDITOR_INVALID_EDIT",
  EDITOR_RENDER_UNAVAILABLE: "EDITOR_RENDER_UNAVAILABLE",
  EDITOR_INVALID_PROJECT: "EDITOR_INVALID_PROJECT",
  EDITOR_INVALID_OPERATION: "EDITOR_INVALID_OPERATION",
  EDITOR_EXPECTS_JSON: "EDITOR_EXPECTS_JSON",
  ANALYSIS_INVALID_MEDIA: "ANALYSIS_INVALID_MEDIA",
  ANALYSIS_NOT_READY: "ANALYSIS_NOT_READY",
  ANALYSIS_ACCESS: "ANALYSIS_ACCESS",
  ANALYSIS_UNVERIFIED: "ANALYSIS_UNVERIFIED",
  UPLOAD_INVALID_ROUTE: "UPLOAD_INVALID_ROUTE",
  UPLOAD_METADATA_TOO_LARGE: "UPLOAD_METADATA_TOO_LARGE",
  UPLOAD_INVALID_METADATA: "UPLOAD_INVALID_METADATA",
  UPLOAD_INVALID_DECLARATION: "UPLOAD_INVALID_DECLARATION",
  UPLOAD_REQUEST_FAILED: "UPLOAD_REQUEST_FAILED",
  EDITOR_REQUEST_FAILED: "EDITOR_REQUEST_FAILED",
  ANALYSIS_REQUEST_FAILED: "ANALYSIS_REQUEST_FAILED",
  UPLOAD_SERVICE_UNAVAILABLE: "UPLOAD_SERVICE_UNAVAILABLE",
  AGENT_RUN_INVALID: "AGENT_RUN_INVALID",
  AGENT_RUN_ACCESS: "AGENT_RUN_ACCESS",
  AGENT_RUN_ROLE: "AGENT_RUN_ROLE",
  AGENT_RUN_CONFLICT: "AGENT_RUN_CONFLICT",
  AGENT_RUN_REQUEST_FAILED: "AGENT_RUN_REQUEST_FAILED",
} as const;

export type ProxyError = (typeof proxyError)[keyof typeof proxyError];

/** Approved compatibility messages for Project envelopes. */
export const projectErrorMessages = {
  PROJECT_SIGN_IN_REQUIRED: "Sign in is required.",
  PROJECT_NOT_FOUND: "The project was not found.",
  PROJECT_DELETE_FORBIDDEN: "Only an Owner can delete a Project.",
  PROJECT_CONFLICT: "The Project changed since it was loaded.",
  UPLOAD_OBJECT_MISMATCH: "The uploaded object does not match the declared upload.",
  OBJECT_STORAGE_UNAVAILABLE: "Object storage is unavailable.",
  SPEECH_LIMITED: "There are too many requests for sound right now. Wait a moment, then try again.",
  PROJECT_SERVICE_UNAVAILABLE: "The Project service is unavailable.",
  PROJECT_SERVICE_UNREACHABLE: "The Project service could not be reached.",
  PROJECT_REQUEST_FAILED: "The request was not completed.",
} as const;

type ProjectError = keyof typeof projectErrorMessages;

export const defaultProjectErrorCode = "PROJECT_REQUEST_FAILED" satisfies ProjectError;

export function projectErrorMessage(code: string): string | undefined {
  if (Object.hasOwn(projectErrorMessages, code)) return projectErrorMessages[code as ProjectError];
  return undefined;
}

/** Resolve a code or a legacy compatibility message to an approved identifier. */
export function bffErrorCode(value: unknown): string | undefined {
  if (typeof value === "string") {
    if (Object.hasOwn(proxyError, value) || Object.hasOwn(projectErrorMessages, value))
      return value;
    const match = Object.entries(projectErrorMessages).find(([, message]) => message === value);
    if (match) return match[0];
  }
  return undefined;
}
