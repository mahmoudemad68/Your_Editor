"""W3C trace context of a job envelope.

It is telemetry only. Nothing reads it to authorize, route or deduplicate work, and
a malformed value is dropped before validation instead of failing the job.
"""

from __future__ import annotations

import re
from typing import Any

from opentelemetry.context import Context
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

_TRACEPARENT = re.compile(r"00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}")
_TRACESTATE_MEMBER = re.compile(
    r"[a-z0-9][a-z0-9_\-*/@]{0,255}="
    r"[\x20-\x2b\x2d-\x3c\x3e-\x7e]{0,255}[\x21-\x2b\x2d-\x3c\x3e-\x7e]"
)
_TRACESTATE_MAX = 512


def accept_trace_context(value: object) -> dict[str, str] | None:
    """Return a clean trace context, or None when the value is not one."""
    if not isinstance(value, dict):
        return None
    traceparent = value.get("traceparent")
    if not isinstance(traceparent, str) or _TRACEPARENT.fullmatch(traceparent) is None:
        return None
    accepted = {"traceparent": traceparent}
    tracestate = value.get("tracestate")
    if (
        isinstance(tracestate, str)
        and len(tracestate) <= _TRACESTATE_MAX
        and all(_TRACESTATE_MEMBER.fullmatch(member) for member in tracestate.split(","))
    ):
        accepted["tracestate"] = tracestate
    return accepted


def with_accepted_trace_context(document: dict[str, Any]) -> dict[str, Any]:
    """The document without a malformed ``traceContext``."""
    cleaned = {key: value for key, value in document.items() if key != "traceContext"}
    accepted = accept_trace_context(document.get("traceContext"))
    if accepted is not None:
        cleaned["traceContext"] = accepted
    return cleaned


def parent_context(value: object) -> Context | None:
    """The remote parent for a consumer span. None starts a new trace."""
    accepted = accept_trace_context(value)
    if accepted is None:
        return None
    return TraceContextTextMapPropagator().extract(accepted, context=Context())
