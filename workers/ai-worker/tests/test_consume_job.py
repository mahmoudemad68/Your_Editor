"""A failed consumer names the exception, even when it carries no message."""

from typing import Any

import pytest

from editagent_ai_worker.infrastructure import consume_job
from editagent_ai_worker.infrastructure.job_queue import QueueProtocolError, _TimedOut


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (_TimedOut(), "_TimedOut: \n"),
        (QueueProtocolError("lost lock for job"), "QueueProtocolError: lost lock for job\n"),
    ],
)
def test_failure_prints_the_exception_type_and_message(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    error: Exception,
    expected: str,
) -> None:
    async def fail(*_args: Any) -> dict[str, Any]:
        raise error

    monkeypatch.setattr(consume_job, "_run", fail)

    assert consume_job.main(["redis", "database", "queue", "consume"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == expected
