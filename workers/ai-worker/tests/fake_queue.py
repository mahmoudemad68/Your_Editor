"""One reserved job for the real consumer, without Redis and PostgreSQL."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from editagent_ai_worker.infrastructure import job_queue

JOB_ID = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f"


def envelope(**changes: Any) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "jobId": JOB_ID,
        "queueName": "media-analysis-v1-transcript",
        "jobType": "analysis.transcript.v1",
        "idempotencyKey": "analysis-1",
        "payload": {"mediaAssetId": "018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f"},
        "timeoutMs": 5000,
        "maxAttempts": 2,
        "attempt": 1,
        "backoffBaseMs": 50,
        "subject": {"kind": "media-asset", "id": "018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f"},
        **changes,
    }


class _Job:
    id = JOB_ID
    attemptsStarted = 1

    def __init__(self, data: dict[str, Any]) -> None:
        self.data = data

    async def moveToCompleted(self, *_args: object) -> None:
        return None

    async def moveToFailed(self, *_args: object) -> None:
        return None


class _History:
    """The ledger rows of one job, without PostgreSQL."""

    def __init__(self) -> None:
        self.status = "Queued"
        self.dead: list[dict[str, Any]] = []

    def validate_analysis(self, _envelope: dict[str, Any]) -> None:
        return None

    def read_status(self, _job_id: str) -> str:
        return self.status

    def begin(self, _job_id: str, _envelope: dict[str, Any]) -> tuple[str, int]:
        self.status = "Running"
        return "started", 1

    def complete(self, *_args: object) -> None:
        self.status = "Completed"

    def retry(self, *_args: object) -> None:
        self.status = "Retrying"

    def cancel(self, *_args: object) -> None:
        self.status = "Cancelled"

    def fail(self, _job_id: str, _reason: str, envelope: dict[str, Any], *_args: object) -> None:
        self.status = "Failed"
        self.dead.append(envelope)


def consume(data: dict[str, Any], handler: Any) -> tuple[dict[str, Any], _History]:
    history = _History()

    async def run() -> dict[str, Any]:
        async def reserve(_token: str) -> _Job:
            return _Job(data)

        async def nothing(*_args: object) -> None:
            return None

        async def owned(*_args: object) -> int:
            return 1

        worker = SimpleNamespace(
            getNextJob=reserve,
            client=SimpleNamespace(get=nothing),
            backend=SimpleNamespace(extendLock=owned, moveStalledJobsToWait=nothing),
            opts={},
        )
        # The real constructor, so a field that it adds cannot be missing here.
        with (
            patch.object(job_queue, "JobHistory", return_value=history),
            patch.object(job_queue, "Worker", return_value=worker),
        ):
            consumer = job_queue.BullMqConsumer(
                "redis://fake", "postgresql://fake", "media-analysis-v1-transcript", 30_000, handler
            )
        return dict(await consumer.consume_one())

    return asyncio.run(run()), history
