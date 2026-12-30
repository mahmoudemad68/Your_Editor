import { type TelemetryConfig } from "./config.js";
import { type TelemetrySdk } from "./telemetry-sdk.js";

const SHUTDOWN_MS = 3_000;

let started: Promise<TelemetrySdk | undefined> | undefined;

/**
 * Starts tracing and metrics for this process. Call it once, from the process entry point.
 * Without an endpoint and a metrics port the SDK is not loaded and nothing uses the network.
 */
export async function startTelemetry(config: TelemetryConfig): Promise<void> {
  if (config.tracesUrl === undefined && config.metrics === undefined) {
    return;
  }
  started ??= import("./telemetry-sdk.js").then((sdk) => sdk.installConfiguredTelemetry(config));
  await started;
}

/** Sends the last spans. An unreachable collector cannot hold up the shutdown. */
export async function stopTelemetry(): Promise<void> {
  const sdk = await started;
  if (sdk === undefined) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHUTDOWN_MS);
  });
  await Promise.race([sdk.shutdown(), deadline]);
  clearTimeout(timer);
}
