"""Prometheus text exposition of the OpenTelemetry metrics, on an internal port."""

from __future__ import annotations

from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from typing import Any

from opentelemetry.sdk.metrics.export import (
    Gauge,
    Histogram,
    HistogramDataPoint,
    InMemoryMetricReader,
    Metric,
    MetricsData,
    NumberDataPoint,
    Sum,
)

CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"


def render_metrics(data: MetricsData | None, service_name: str) -> str:
    lines = [
        "# HELP target_info Target metadata",
        "# TYPE target_info gauge",
        f"target_info{_labels({'service_name': service_name})} 1",
    ]
    for resource in data.resource_metrics if data is not None else []:
        for scope in resource.scope_metrics:
            for metric in scope.metrics:
                lines.extend(_metric(metric))
    return "\n".join(lines) + "\n"


def _metric(metric: Metric) -> list[str]:
    data = metric.data
    if isinstance(data, Histogram):
        kind = "histogram"
    elif isinstance(data, Sum) and data.is_monotonic:
        kind = "counter"
    elif isinstance(data, Gauge | Sum):
        kind = "gauge"
    else:
        return []
    lines = [
        f"# HELP {metric.name} {_help(metric.description or metric.name)}",
        f"# TYPE {metric.name} {kind}",
    ]
    for point in data.data_points:
        if isinstance(point, HistogramDataPoint):
            lines.extend(_histogram(metric.name, point))
        elif isinstance(point, NumberDataPoint):
            lines.append(f"{metric.name}{_labels(point.attributes or {})} {point.value}")
    return lines


def _histogram(name: str, point: HistogramDataPoint) -> list[str]:
    labels = dict(point.attributes or {})
    lines: list[str] = []
    total = 0
    bounds = [*(f"{bound:g}" for bound in point.explicit_bounds), "+Inf"]
    for bound, count in zip(bounds, point.bucket_counts, strict=True):
        total += count
        lines.append(f"{name}_bucket{_labels({**labels, 'le': bound})} {total}")
    lines.append(f"{name}_sum{_labels(labels)} {point.sum}")
    lines.append(f"{name}_count{_labels(labels)} {point.count}")
    return lines


def _labels(attributes: Mapping[str, Any]) -> str:
    if not attributes:
        return ""
    return "{" + ",".join(f'{key}="{_escape(value)}"' for key, value in attributes.items()) + "}"


def _escape(value: Any) -> str:
    return _help(str(value)).replace('"', '\\"')


def _help(text: str) -> str:
    return text.replace("\\", "\\\\").replace("\n", "\\n")


def start_metrics_server(
    host: str, port: int, reader: InMemoryMetricReader, service_name: str
) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path.split("?", 1)[0] != "/metrics":
                self.send_error(404)
                return
            body = render_metrics(reader.get_metrics_data(), service_name).encode("utf-8")
            self.send_response(200)
            self.send_header("content-type", CONTENT_TYPE)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            del format, args

    server = ThreadingHTTPServer((host, port), Handler)
    Thread(target=server.serve_forever, name="ai-worker-metrics", daemon=True).start()
    return server
