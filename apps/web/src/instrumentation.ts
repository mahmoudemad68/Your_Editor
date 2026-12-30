export async function register(): Promise<void> {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  const { loadTelemetryConfig, loadWebConfig } = await import("./infrastructure/config");
  loadWebConfig();
  const { startTelemetry } = await import("@editagent/shared");
  await startTelemetry(loadTelemetryConfig());
  const { jobStreamRegistry } = await import("./infrastructure/job-stream-lifecycle");
  jobStreamRegistry.install();
}

/** Next.js calls this for every error of a server render, route handler or proxy. */
export async function onRequestError(error: unknown): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  const { recordError } = await import("@editagent/shared");
  recordError("web.request", error);
}
