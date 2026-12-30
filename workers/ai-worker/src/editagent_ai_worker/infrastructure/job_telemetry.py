"""Spans and metrics of one queue job, with the names the TypeScript workers use.

Labels hold code-defined names only. Exception messages stay out: they can quote a
path, a transcript or a connection string.
"""

from __future__ import annotations

import re
import time
import traceback
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from opentelemetry import metrics, trace
from opentelemetry.trace import Span, SpanKind, Status, StatusCode

from editagent_ai_worker.infrastructure.trace_context import parent_context

_SCOPE = "editagent"
_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}")
_FRAMES_MAX = 20
_STACK_LENGTH_MAX = 4096
_JOB_SECONDS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600]
_STATES = {
    "completed": "finished",
    "retrying": "retrying",
    "cancelled": "cancelled",
    "failed": "failed",
}

_meter = metrics.get_meter(_SCOPE)
_transitions = _meter.create_counter(
    "editagent_job_transitions_total", description="Job state changes by job type."
)
_duration = _meter.create_histogram(
    "editagent_job_duration_seconds",
    description="Time one worker spent on one job attempt.",
    explicit_bucket_boundaries_advisory=_JOB_SECONDS,
)
_errors = _meter.create_counter(
    "editagent_errors_total",
    description="Recorded exceptions by source, job type and error type.",
)


class ObservedJob:
    """The open span of a reserved job and the facts its metrics need."""

    def __init__(self, span: Span, job_type: str) -> None:
        self._span = span
        self._job_type = job_type if _LABEL.fullmatch(job_type) else "other"
        self._started: float | None = None
        self._error_recorded = False

    def started(self) -> None:
        self._started = time.monotonic()
        self._transition("started")

    def failed(self, error_type: str, error: BaseException | None = None) -> None:
        """Record the first error of this attempt. A later summary of it adds nothing."""
        if self._error_recorded:
            return
        self._error_recorded = True
        record_error("job", error_type, self._job_type)
        attributes = {"exception.type": error_type}
        if error is not None:
            attributes["exception.stacktrace"] = _frames(error)
        self._span.set_status(Status(StatusCode.ERROR, error_type))
        self._span.set_attribute("error.type", error_type)
        self._span.add_event("exception", attributes)

    def exhausted(self) -> None:
        """An earlier worker was lost during the last attempt."""
        self.failed("worker_failed")
        self._transition("failed")

    def settled(self, result: str) -> None:
        if self._started is None:
            return
        state = _STATES.get(result)
        self._span.set_attribute("job.outcome", state or "abandoned")
        if state is not None:
            self._transition(state)
        _duration.record(
            time.monotonic() - self._started,
            {"job_type": self._job_type, "outcome": state or "abandoned"},
        )

    def _transition(self, state: str) -> None:
        _transitions.add(1, {"job_type": self._job_type, "state": state})


_current: ContextVar[ObservedJob | None] = ContextVar("observed_job", default=None)


@contextmanager
def observe_job(envelope: dict[str, Any]) -> Iterator[ObservedJob]:
    """Continue the trace of the enqueuing span while this worker holds the job."""
    subject = envelope["subject"]
    job_type = str(envelope["jobType"])
    with trace.get_tracer(_SCOPE).start_as_current_span(
        f"process {job_type}",
        context=parent_context(envelope.get("traceContext")),
        kind=SpanKind.CONSUMER,
        attributes={
            "messaging.system": "bullmq",
            "messaging.destination.name": str(envelope["queueName"]),
            "messaging.message.id": str(envelope["jobId"]),
            "job.type": job_type,
            "job.subject.kind": str(subject["kind"]),
            "job.subject.id": str(subject["id"]),
            "job.attempt": int(envelope["attempt"]),
        },
        record_exception=False,
        set_status_on_exception=False,
    ) as span:
        observed = ObservedJob(span, job_type)
        token = _current.set(observed)
        try:
            yield observed
        except Exception as error:
            observed.failed(type(error).__name__, error)
            raise
        finally:
            _current.reset(token)


def current_job_failed(error_type: str, error: BaseException | None = None) -> None:
    """Mark the job of this task as failed. Without an observed job it does nothing."""
    observed = _current.get()
    if observed is not None:
        observed.failed(error_type, error)


def record_error(source: str, error_type: str, job_type: str = "") -> None:
    _errors.add(1, {"source": source, "job_type": job_type, "error_type": error_type})


def _frames(error: BaseException) -> str:
    frames = traceback.extract_tb(error.__traceback__)[-_FRAMES_MAX:]
    return "\n".join(f"{frame.filename}:{frame.lineno} in {frame.name}" for frame in frames)[
        :_STACK_LENGTH_MAX
    ]
