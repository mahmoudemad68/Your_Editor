"""Consumes one envelope from stdin with the real consumer and prints its spans as OTLP JSON.

``tests/integration/connected-trace.test.mjs`` runs it to cross from TypeScript to Python.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from editagent_ai_worker.infrastructure.otlp_exporter import encode_spans
from editagent_ai_worker.infrastructure.tracing import install_tracing
from fake_queue import consume


def main() -> None:
    exporter = InMemorySpanExporter()
    install_tracing("ai-worker", [SimpleSpanProcessor(exporter)])

    async def analyze(_envelope: dict[str, Any], _processes: object) -> str:
        return "complete"

    result, _ = consume(json.load(sys.stdin), analyze)
    json.dump({"result": result, **encode_spans(exporter.get_finished_spans())}, sys.stdout)


if __name__ == "__main__":
    main()
