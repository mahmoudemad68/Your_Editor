"""Trace continuation, metrics and the off state of the worker's telemetry."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest
from opentelemetry import trace
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind, StatusCode

from editagent_ai_worker.infrastructure.config import (
    ConfigurationError,
    TelemetrySettings,
    load_telemetry_settings,
)
from editagent_ai_worker.infrastructure.otlp_exporter import OtlpJsonSpanExporter, encode_spans
from editagent_ai_worker.infrastructure.prometheus_text import render_metrics, start_metrics_server
from editagent_ai_worker.infrastructure.trace_context import accept_trace_context
from editagent_ai_worker.infrastructure.tracing import (
    install_metrics,
    install_tracing,
    start_telemetry,
)
from fake_queue import JOB_ID, consume, envelope

TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"
PARENT_ID = "00f067aa0ba902b7"
TRACEPARENT = f"00-{TRACE_ID}-{PARENT_ID}-01"


class _Telemetry:
    def __init__(self) -> None:
        self.exporter = InMemorySpanExporter()
        self.reader = InMemoryMetricReader()
        install_tracing("ai-worker", [SimpleSpanProcessor(self.exporter)])
        install_metrics("ai-worker", [self.reader])

    def metrics(self) -> str:
        return render_metrics(self.reader.get_metrics_data(), "ai-worker")


@pytest.fixture(scope="module")
def installed() -> _Telemetry:
    # The global providers of the OpenTelemetry API can be set once per process.
    return _Telemetry()


@pytest.fixture
def telemetry(installed: _Telemetry) -> Iterator[_Telemetry]:
    installed.exporter.clear()
    yield installed


def test_a_consumed_job_continues_the_trace_of_its_producer(telemetry: _Telemetry) -> None:
    seen: list[str] = []

    async def handler(_envelope: dict[str, Any], _processes: object) -> str:
        seen.append(f"{trace.get_current_span().get_span_context().trace_id:032x}")
        return "complete"

    result, _ = consume(envelope(traceContext={"traceparent": TRACEPARENT}), handler)
    assert result["status"] == "Completed"
    (span,) = telemetry.exporter.get_finished_spans()
    assert span.context is not None and span.parent is not None
    assert f"{span.context.trace_id:032x}" == TRACE_ID
    assert f"{span.parent.span_id:016x}" == PARENT_ID
    assert span.parent.is_remote
    assert span.kind is SpanKind.CONSUMER
    assert span.name == "process analysis.transcript.v1"
    assert span.attributes is not None
    assert span.attributes["messaging.message.id"] == JOB_ID
    assert span.attributes["job.outcome"] == "finished"
    assert seen == [TRACE_ID]


@pytest.mark.parametrize(
    "value",
    [
        "not an object",
        {"traceparent": "00-short"},
        {"traceparent": f"{TRACEPARENT}\n"},
        {"traceparent": TRACEPARENT, "extra": 1},
        {"traceparent": f"00-{'0' * 32}-{PARENT_ID}-01"},
    ],
)
def test_a_malformed_trace_context_never_fails_the_job(telemetry: _Telemetry, value: Any) -> None:
    async def handler(received: dict[str, Any], _processes: object) -> str:
        assert received.get("traceContext") in (None, {"traceparent": TRACEPARENT})
        return "complete"

    result, history = consume(envelope(traceContext=value), handler)
    assert result["status"] == "Completed"
    assert history.dead == []
    assert len(telemetry.exporter.get_finished_spans()) == 1


def test_trace_state_is_kept_only_when_it_is_well_formed() -> None:
    kept = {"traceparent": TRACEPARENT, "tracestate": "vendor=a b,other@x=1"}
    assert accept_trace_context(kept) == kept
    for tracestate in ("", "novalue", "a=1,", "a=" + "x" * 600, 3):
        assert accept_trace_context({"traceparent": TRACEPARENT, "tracestate": tracestate}) == {
            "traceparent": TRACEPARENT
        }


def test_a_failure_is_recorded_without_its_message(telemetry: _Telemetry) -> None:
    async def handler(_envelope: dict[str, Any], _processes: object) -> str:
        raise OSError("PRIVATE_CANARY /uploads/holiday.mp4")

    result, _ = consume(envelope(attempt=2), handler)
    assert result["status"] == "Retrying"
    (span,) = telemetry.exporter.get_finished_spans()
    assert span.status.status_code is StatusCode.ERROR
    assert [event.name for event in span.events] == ["exception"]
    attributes = span.events[0].attributes
    assert attributes is not None
    assert attributes["exception.type"] == "OSError"
    assert "test_telemetry.py" in str(attributes["exception.stacktrace"])
    text = telemetry.metrics()
    assert (
        'editagent_errors_total{source="job",job_type="analysis.transcript.v1",'
        'error_type="OSError"} 1' in text
    )
    assert "PRIVATE_CANARY" not in json.dumps(encode_spans([span])) + text


def test_an_invalid_envelope_is_counted_and_opens_no_span(telemetry: _Telemetry) -> None:
    result, _ = consume({"schemaVersion": 1}, None)
    assert result["status"] == "Failed"
    assert telemetry.exporter.get_finished_spans() == ()
    assert 'source="job.envelope"' in telemetry.metrics()


def test_metrics_use_the_names_of_the_typescript_workers(telemetry: _Telemetry) -> None:
    async def handler(_envelope: dict[str, Any], _processes: object) -> tuple[str, str]:
        return "permanent", "Analysis failed"

    consume(envelope(jobType="analysis.speech.v1"), handler)
    text = telemetry.metrics()
    for line in (
        "# TYPE editagent_job_transitions_total counter",
        'editagent_job_transitions_total{job_type="analysis.speech.v1",state="started"} 1',
        'editagent_job_transitions_total{job_type="analysis.speech.v1",state="failed"} 1',
        "# TYPE editagent_job_duration_seconds histogram",
        'editagent_job_duration_seconds_bucket{job_type="analysis.speech.v1",'
        'outcome="failed",le="0.5"} 1',
        'editagent_job_duration_seconds_bucket{job_type="analysis.speech.v1",'
        'outcome="failed",le="+Inf"} 1',
        'editagent_job_duration_seconds_count{job_type="analysis.speech.v1",outcome="failed"} 1',
    ):
        assert f"{line}\n" in text


def test_the_metrics_server_serves_one_path(telemetry: _Telemetry) -> None:
    server = start_metrics_server("127.0.0.1", 0, telemetry.reader, "ai-worker")
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        with urllib.request.urlopen(f"{base}/metrics", timeout=5) as response:
            assert response.headers["content-type"].startswith("text/plain")
            assert 'target_info{service_name="ai-worker"} 1' in response.read().decode()
        with pytest.raises(urllib.error.HTTPError) as missing:
            urllib.request.urlopen(f"{base}/", timeout=5)
        assert missing.value.code == 404
    finally:
        server.shutdown()
        server.server_close()


def test_spans_are_sent_as_otlp_json(telemetry: _Telemetry) -> None:
    bodies: list[tuple[str, dict[str, Any]]] = []

    class Collector(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            body = self.rfile.read(int(self.headers["content-length"]))
            bodies.append((self.path, json.loads(body)))
            self.send_response(200)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            del format, args

    async def handler(_envelope: dict[str, Any], _processes: object) -> str:
        return "complete"

    consume(envelope(traceContext={"traceparent": TRACEPARENT}), handler)
    spans = telemetry.exporter.get_finished_spans()
    server = HTTPServer(("127.0.0.1", 0), Collector)
    thread = threading.Thread(target=server.handle_request)
    thread.start()
    url = f"http://127.0.0.1:{server.server_address[1]}/v1/traces"
    assert OtlpJsonSpanExporter(url).export(spans).name == "SUCCESS"
    thread.join(timeout=5)
    server.server_close()
    ((path, body),) = bodies
    assert path == "/v1/traces"
    (resource,) = body["resourceSpans"]
    assert {"key": "service.name", "value": {"stringValue": "ai-worker"}} in resource["resource"][
        "attributes"
    ]
    (span,) = resource["scopeSpans"][0]["spans"]
    assert span["traceId"] == TRACE_ID
    assert span["parentSpanId"] == PARENT_ID
    assert span["kind"] == 5
    assert {"key": "job.attempt", "value": {"intValue": "1"}} in span["attributes"]
    # The collector is gone. A lost batch is reported and raises nothing.
    assert OtlpJsonSpanExporter(url, timeout_seconds=1).export(spans).name == "FAILURE"


def test_telemetry_is_off_without_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    def denied(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("Unconfigured telemetry must not open a connection")

    for name in ("OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_PROMETHEUS_PORT"):
        monkeypatch.setenv(name, "")
    monkeypatch.setattr(socket.socket, "connect", denied)
    monkeypatch.setattr(socket.socket, "bind", denied)
    settings = load_telemetry_settings()
    assert settings.traces_url is None and settings.metrics_port is None
    start_telemetry(settings)()


def test_telemetry_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://tempo:4318")
    monkeypatch.setenv("OTEL_EXPORTER_PROMETHEUS_PORT", "9464")
    settings = TelemetrySettings()
    assert settings.traces_url == "http://tempo:4318/v1/traces"
    assert (settings.metrics_host, settings.metrics_port) == ("127.0.0.1", 9464)
    assert settings.service_name == "ai-worker"
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    assert TelemetrySettings().traces_url is None
    assert TelemetrySettings().metrics_port is None
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://user:PRIVATE_CANARY@tempo:4318")
    with pytest.raises(ConfigurationError, match="OTEL_EXPORTER_OTLP_ENDPOINT") as refused:
        load_telemetry_settings()
    assert "PRIVATE_CANARY" not in str(refused.value)
