"""OpenTelemetry for the worker process. It stays off until it is configured."""

from __future__ import annotations

from collections.abc import Callable, Sequence

from opentelemetry import metrics, trace
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader, MetricReader
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from editagent_ai_worker.infrastructure.config import TelemetrySettings
from editagent_ai_worker.infrastructure.otlp_exporter import OtlpJsonSpanExporter
from editagent_ai_worker.infrastructure.prometheus_text import start_metrics_server


def start_telemetry(settings: TelemetrySettings) -> Callable[[], None]:
    """Start what is configured. The returned function sends the last spans and stops."""
    closers: list[Callable[[], None]] = []
    traces_url = settings.traces_url
    if traces_url is not None:
        exporter = OtlpJsonSpanExporter(traces_url)
        provider = install_tracing(settings.service_name, [BatchSpanProcessor(exporter)])
        closers.append(provider.shutdown)
    port = settings.metrics_port
    if port is not None:
        reader = InMemoryMetricReader()
        install_metrics(settings.service_name, [reader])
        server = start_metrics_server(settings.metrics_host, port, reader, settings.service_name)
        closers.extend([server.shutdown, server.server_close])

    def stop() -> None:
        for close in closers:
            close()

    return stop


def install_tracing(service_name: str, processors: Sequence[SpanProcessor]) -> TracerProvider:
    # The sampler comes from OTEL_TRACES_SAMPLER and OTEL_TRACES_SAMPLER_ARG.
    provider = TracerProvider(resource=Resource({"service.name": service_name}))
    for processor in processors:
        provider.add_span_processor(processor)
    trace.set_tracer_provider(provider)
    return provider


def install_metrics(service_name: str, readers: Sequence[MetricReader]) -> MeterProvider:
    provider = MeterProvider(
        metric_readers=readers, resource=Resource({"service.name": service_name})
    )
    metrics.set_meter_provider(provider)
    return provider
