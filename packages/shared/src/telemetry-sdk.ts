/**
 * The OpenTelemetry SDK. Only startTelemetry loads this file, and only when an endpoint
 * or a metrics port is configured: loading it costs more than starting a job child.
 */

import { context, metrics, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { PrometheusExporter } from "@opentelemetry/exporter-prometheus";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, type MetricReader } from "@opentelemetry/sdk-metrics";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";

import { type TelemetryConfig } from "./config.js";

export interface TelemetrySdk {
  shutdown(): Promise<void>;
}

export interface TelemetryPipeline {
  readonly spanProcessors: readonly SpanProcessor[];
  readonly metricReaders: readonly MetricReader[];
}

export function installConfiguredTelemetry(config: TelemetryConfig): TelemetrySdk {
  return installTelemetry(config.serviceName, {
    spanProcessors:
      config.tracesUrl === undefined
        ? []
        : [new BatchSpanProcessor(new OTLPTraceExporter({ url: config.tracesUrl }))],
    metricReaders:
      config.metrics === undefined
        ? []
        : [
            new PrometheusExporter({
              host: config.metrics.host,
              port: config.metrics.port,
              withoutScopeInfo: true,
            }),
          ],
  });
}

/** Registers the global providers. A pipeline half without a consumer stays the API's no-op. */
export function installTelemetry(serviceName: string, pipeline: TelemetryPipeline): TelemetrySdk {
  const resource = resourceFromAttributes({ "service.name": serviceName });
  const closers: (() => Promise<void>)[] = [];
  if (pipeline.spanProcessors.length > 0) {
    // The sampler comes from OTEL_TRACES_SAMPLER and OTEL_TRACES_SAMPLER_ARG.
    const tracing = new BasicTracerProvider({
      resource,
      spanProcessors: [...pipeline.spanProcessors],
      spanLimits: { attributeValueLengthLimit: 4096 },
    });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(tracing);
    closers.push(() => tracing.shutdown());
  }
  if (pipeline.metricReaders.length > 0) {
    const metering = new MeterProvider({ resource, readers: [...pipeline.metricReaders] });
    metrics.setGlobalMeterProvider(metering);
    closers.push(() => metering.shutdown());
  }
  return {
    async shutdown() {
      await Promise.allSettled(closers.map((close) => close()));
    },
  };
}
