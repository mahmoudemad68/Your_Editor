"""A cancelled guard, renewal or lock check must stop, even when its reply has just arrived.

Python 3.11's asyncio.wait_for drops a cancellation that lands after the inner
call finished but before the waiter resumes. Each test sweeps the cancellation
over the event loop turns that follow a reply, so that turn is always covered.
"""

import asyncio
from collections.abc import Callable, Coroutine
from types import SimpleNamespace
from typing import Any

import pytest

from editagent_ai_worker.infrastructure import job_queue

JOB_ID = "job"
TOKEN = "token"
TURNS = range(8)


class _Redis:
    """Holds the first reply to each command until the test releases it."""

    def __init__(self, extended: int = 1) -> None:
        loop = asyncio.get_running_loop()
        self.extended = extended
        self.get_sent = asyncio.Event()
        self.extend_sent = asyncio.Event()
        self.get_reply: asyncio.Future[None] = loop.create_future()
        self.extend_reply: asyncio.Future[None] = loop.create_future()

    async def get(self, _key: str) -> None:
        self.get_sent.set()
        await asyncio.shield(self.get_reply)

    async def extendLock(self, _job_id: str, _token: str, _lock_ms: int) -> int:
        self.extend_sent.set()
        await asyncio.shield(self.extend_reply)
        return self.extended


def _consumer(redis: _Redis) -> job_queue.BullMqConsumer:
    consumer = object.__new__(job_queue.BullMqConsumer)
    consumer._worker = SimpleNamespace(client=redis, backend=redis)
    consumer._lock_ms = 100
    consumer._processes = []
    return consumer


async def _turns(count: int) -> None:
    for _ in range(count):
        await asyncio.sleep(0)


async def _cancel_after_reply(
    start: Callable[[job_queue.BullMqConsumer], Coroutine[Any, Any, None]],
    sent: Callable[[_Redis], asyncio.Event],
    reply: Callable[[_Redis], asyncio.Future[None]],
    turns: int,
) -> bool:
    redis = _Redis()
    task = asyncio.create_task(start(_consumer(redis)))
    await sent(redis).wait()
    await _turns(3)  # let the caller block on the reply
    reply(redis).set_result(None)
    await _turns(turns)
    task.cancel()
    await asyncio.wait({task}, timeout=1)
    stopped = task.cancelled()
    if not task.done():
        task.cancel()
        await asyncio.wait({task})
    return stopped


@pytest.mark.parametrize("turns", TURNS)
def test_guard_stops_when_cancelled_as_its_reply_arrives(turns: int) -> None:
    assert asyncio.run(
        _cancel_after_reply(
            lambda consumer: consumer._guard(JOB_ID, 60_000),
            lambda redis: redis.get_sent,
            lambda redis: redis.get_reply,
            turns,
        )
    )


@pytest.mark.parametrize("turns", TURNS)
def test_renewal_stops_when_cancelled_as_its_reply_arrives(turns: int) -> None:
    assert asyncio.run(
        _cancel_after_reply(
            lambda consumer: consumer._renew(JOB_ID, TOKEN),
            lambda redis: redis.extend_sent,
            lambda redis: redis.extend_reply,
            turns,
        )
    )


@pytest.mark.parametrize("turns", TURNS)
def test_ownership_check_stops_when_cancelled_as_its_reply_arrives(turns: int) -> None:
    async def own_then_wait(consumer: job_queue.BullMqConsumer) -> None:
        # Keeps the caller alive after the check, so a dropped cancellation shows.
        await consumer._owns(JOB_ID, TOKEN)
        await asyncio.Event().wait()

    assert asyncio.run(
        _cancel_after_reply(
            own_then_wait,
            lambda redis: redis.extend_sent,
            lambda redis: redis.extend_reply,
            turns,
        )
    )


@pytest.mark.parametrize("turns", TURNS)
def test_lost_lock_is_reported_without_waiting_for_the_job_timeout(turns: int) -> None:
    async def scenario() -> dict[str, Any]:
        redis = _Redis(extended=0)
        consumer = _consumer(redis)

        async def hold(_envelope: Any, _processes: Any) -> str:
            await asyncio.Event().wait()
            return "complete"

        consumer._handler = hold
        renewal = asyncio.create_task(consumer._renew(JOB_ID, TOKEN))
        envelope = {"timeoutMs": 1_000, "attempt": 1, "maxAttempts": 2}
        run = asyncio.create_task(consumer._run_guarded(object(), TOKEN, JOB_ID, envelope, renewal))
        await asyncio.gather(redis.get_sent.wait(), redis.extend_sent.wait())
        await _turns(3)
        # The refused renewal and the cancel check answer almost together.
        redis.extend_reply.set_result(None)
        await _turns(turns)
        redis.get_reply.set_result(None)
        return await run

    assert asyncio.run(scenario()) == {"result": "lock-lost", "jobId": JOB_ID}
