import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { ApiResult } from "../../project-contract";
import type { DemoOutcomeScript, DemoRuntime } from "./runtime";

/** Scripted non-success outcome, worded so it is clearly simulated. */
export function scriptedOutcome<T>(script: DemoOutcomeScript): CapabilityOutcome<T> | null {
  switch (script) {
    case "success":
      return null;
    case "failure":
      return {
        kind: "error",
        message: "Simulated failure in the demo workspace.",
        retryable: true,
      };
    case "conflict":
      return {
        kind: "conflict",
        message: "Simulated conflict: the sample timeline changed. Reload to review it.",
      };
    case "forbidden":
      return {
        kind: "forbidden",
        cause: "forbidden",
        message: "Simulated permission change: this sample role cannot make that change.",
      };
    case "not-found":
      return { kind: "not-found", message: "This sample item is not available." };
    case "unavailable":
      return {
        kind: "unavailable",
        reason: "NO_PREPARED_RESULT",
        message: "The demo has no prepared result for this action.",
      };
  }
}

/** Scripted non-success result for the existing ApiResult-based ports. */
export function scriptedApiResult<T>(script: DemoOutcomeScript): ApiResult<T> | null {
  const outcome = scriptedOutcome<T>(script);
  if (outcome === null) return null;
  switch (outcome.kind) {
    case "conflict":
      return { ok: false, status: 409, message: outcome.message };
    case "unauthenticated":
      return { ok: false, status: 401, message: outcome.message };
    case "forbidden":
      return { ok: false, status: 403, message: outcome.message };
    case "not-found":
      return { ok: false, status: 404, message: outcome.message };
    case "unavailable":
      return { ok: false, status: 501, message: outcome.message };
    default:
      return { ok: false, status: 500, message: "Simulated failure in the demo workspace." };
  }
}

/** Result for an ApiResult call that was cancelled or whose workspace was disposed. */
export const cancelledApiResult = <T>(): ApiResult<T> => ({
  ok: false,
  status: 0,
  message: "The request was cancelled.",
});

export const notFoundApiResult = <T>(): ApiResult<T> => ({
  ok: false,
  status: 404,
  message: "This sample item is not available.",
});

/** Deep copy so callers can never mutate fixture data shared by other workspaces. */
export function copy<T>(value: T): T {
  return structuredClone(value);
}

/**
 * One simulated step of a capability call: waits, then applies the operation's script, then
 * produces the fixture result. Abort or dispose resolves `cancelled` and leaves no timer behind.
 */
export async function demoStep<T>(
  runtime: DemoRuntime,
  operation: string,
  signal: AbortSignal | undefined,
  produce: () => CapabilityOutcome<T> | Promise<CapabilityOutcome<T>>,
): Promise<CapabilityOutcome<T>> {
  if (!(await runtime.wait(signal))) return { kind: "cancelled" };
  return scriptedOutcome<T>(runtime.outcome(operation)) ?? produce();
}
