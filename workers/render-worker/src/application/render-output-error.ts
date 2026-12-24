import type { RenderOutputFailure } from "@editagent/domain";

/**
 * A render that cannot keep its contract, before or after it ran. `code` is the only part that leaves the worker; the
 * message is internal diagnostics.
 */
export class RenderOutputError extends Error {
  constructor(
    readonly code: RenderOutputFailure,
    message: string = code,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RenderOutputError";
  }
}
