/** In-memory telemetry for tests. Production code must not import this file. */

import { context, metrics, trace } from "@opentelemetry/api";
import { PrometheusSerializer } from "@opentelemetry/exporter-prometheus";
import { MetricReader } from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";

import { installTelemetry } from "./telemetry-sdk.js";

export interface CapturedTelemetry {
  /** Finished spans, oldest first. */
  spans(): ReadableSpan[];
  /** What a Prometheus scrape would return. */
  metricsText(): Promise<string>;
  reset(): void;
  stop(): Promise<void>;
}

class ManualReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export function captureTelemetry(serviceName = "test"): CapturedTelemetry {
  const exporter = new InMemorySpanExporter();
  const reader = new ManualReader();
  const sdk = installTelemetry(serviceName, {
    spanProcessors: [new SimpleSpanProcessor(exporter)],
    metricReaders: [reader],
  });
  return {
    spans: () => exporter.getFinishedSpans(),
    async metricsText() {
      const { resourceMetrics } = await reader.collect();
      return new PrometheusSerializer("", false, undefined, true, true).serialize(resourceMetrics);
    },
    reset: () => exporter.reset(),
    async stop() {
      await sdk.shutdown();
      trace.disable();
      metrics.disable();
      context.disable();
    },
  };
}
