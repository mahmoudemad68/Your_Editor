import type { ApiResult } from "../project-contract";

/**
 * Canonical media time: a non-negative integer number of microseconds as a decimal string
 * (ADR-008). Ports never carry float seconds. Convert with BigInt at the edge that displays it.
 */
export type MicrosecondString = string;

/** Domain minimum: media time is non-negative (packages/domain kernel/time.ts). */
export const MIN_MICROSECONDS = 0n;
/** Largest value the canonical int64 encodings accept (the schemas' signed 64-bit maximum). */
export const MAX_MICROSECONDS = 9_223_372_036_854_775_807n;

/** Canonical decimal form: no sign, no leading zeros, at most 19 digits (int64 width). */
const MICROSECONDS = /^(?:0|[1-9][0-9]{0,18})$/;

export function isMicrosecondString(value: unknown): value is MicrosecondString {
  if (typeof value !== "string" || !MICROSECONDS.test(value)) return false;
  const parsed = BigInt(value);
  return parsed >= MIN_MICROSECONDS && parsed <= MAX_MICROSECONDS;
}

/** Why a capability cannot run in this workspace. Stable codes for UI copy and tests. */
export type UnavailableReason =
  /** Prompt planning is not configured in production (AI planning is not admitted). */
  | "PLANNER_NOT_CONFIGURED"
  /** The API has an operation but this web app exposes no same-origin route for it yet. */
  | "NO_WEB_ROUTE"
  /** No backend API exists for this capability yet. */
  | "NO_BACKEND_API"
  /** The capability is a planned design shown only in the demo workspace. */
  | "DEMO_ONLY"
  /** The demo has no prepared result for this combination; it will not invent one. */
  | "NO_PREPARED_RESULT";

export type CapabilityMessageParameters = Readonly<Record<string, string | number>>;

type CapabilityMessage = {
  /** Stable copy key for live availability, or the existing safe message for other adapters. */
  readonly message: string;
  readonly parameters?: CapabilityMessageParameters;
};

export interface CallOptions {
  /** Aborting resolves the call with `cancelled`. It does not roll back accepted work. */
  readonly signal?: AbortSignal;
}

/**
 * Typed outcome of a capability call. Live and demo implementations return the same union, so
 * presentation handles every state explicitly and never assumes success.
 */
export type CapabilityOutcome<T> =
  | { readonly kind: "success"; readonly data: T }
  | ({ readonly kind: "unavailable"; readonly reason: UnavailableReason } & CapabilityMessage)
  | { readonly kind: "conflict"; readonly message: string }
  /** No valid session (HTTP 401). Presentation starts re-authentication, not a permission notice. */
  | { readonly kind: "unauthenticated"; readonly message: string }
  | {
      /** Signed in, but not allowed (HTTP 403). */
      readonly kind: "forbidden";
      /** `revoked` when access the user previously had was withdrawn. */
      readonly cause: "forbidden" | "revoked";
      readonly message: string;
    }
  | { readonly kind: "not-found"; readonly message: string }
  | { readonly kind: "cancelled" }
  | {
      readonly kind: "error";
      /** Safe, user-facing text. Never upstream bodies, stack traces or identifiers of internals. */
      readonly message: string;
      readonly retryable: boolean;
    };

export type CapabilityAvailability =
  | { readonly available: true }
  | ({ readonly available: false; readonly reason: UnavailableReason } & CapabilityMessage);

export const success = <T>(data: T): CapabilityOutcome<T> => ({ kind: "success", data });

export const cancelled = <T>(): CapabilityOutcome<T> => ({ kind: "cancelled" });

export const unavailable = <T>(
  reason: UnavailableReason,
  message: string,
  parameters?: CapabilityMessageParameters,
): CapabilityOutcome<T> => ({
  kind: "unavailable",
  reason,
  message,
  ...(parameters ? { parameters } : {}),
});

export const notFound = <T>(message = "This item is not available."): CapabilityOutcome<T> => ({
  kind: "not-found",
  message,
});

/** Synchronous availability descriptor matching an `unavailable` outcome. */
export function unavailableCapability(
  reason: UnavailableReason,
  message: string,
  parameters?: CapabilityMessageParameters,
): CapabilityAvailability {
  return { available: false, reason, message, ...(parameters ? { parameters } : {}) };
}

export const AVAILABLE: CapabilityAvailability = Object.freeze({ available: true });

/**
 * Maps the existing same-origin transport result to a capability outcome. BFF messages are
 * already redacted by the server routes; transport failures (status 0) get a fixed message.
 */
export function fromApiResult<T>(result: ApiResult<T>, signal?: AbortSignal): CapabilityOutcome<T> {
  if (signal?.aborted) return cancelled();
  if (result.ok) return success(result.data);
  const { status, message } = result;
  if (status === 404) return { kind: "not-found", message };
  if (status === 409 || status === 412) return { kind: "conflict", message };
  if (status === 401) return { kind: "unauthenticated", message };
  if (status === 403) return { kind: "forbidden", cause: "forbidden", message };
  if (status === 0)
    return { kind: "error", message: "The service could not be reached.", retryable: true };
  return { kind: "error", message, retryable: status >= 500 || status === 429 };
}
