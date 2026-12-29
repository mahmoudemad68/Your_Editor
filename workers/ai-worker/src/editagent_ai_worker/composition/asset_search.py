"""Keeps the vectors of the asset search complete and embeds the texts of running searches."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import psycopg
import structlog

from editagent_ai_worker.application.asset_search import embed_asset, embed_query, next_asset
from editagent_ai_worker.domain.asset_search import AssetEmbedder, AssetSearchStore
from editagent_ai_worker.infrastructure.asset_search_store import PostgresAssetSearchStore
from editagent_ai_worker.infrastructure.job_queue import BullMqConsumer
from editagent_ai_worker.infrastructure.onnx_embedder import OnnxAssetEmbedder

QUERY_QUEUE = "asset-embed-query-v1"
IDLE_SECONDS = 0.1
SWEEP_SECONDS = 5.0
RETRY_SECONDS = 2.0
# With QUERY_LIFETIME_MS, this keeps the ten minutes of docs/contracts/asset-registry.md.
PRUNE_SECONDS = 10.0


class AssetSweep:
    """Embeds one asset at a time, so that a waiting search is never behind a whole library."""

    def __init__(self, store: AssetSearchStore, embedder: AssetEmbedder) -> None:
        self._store = store
        self._embedder = embedder
        # An asset that fails is tried again after a restart. It cannot stop the ones behind it.
        self._failed: list[str] = []

    def step(self) -> bool:
        """False when there is nothing left to do."""
        asset = next_asset(self._store, self._embedder, self._failed)
        if asset is None:
            return False
        try:
            embed_asset(self._store, self._embedder, asset)
        except psycopg.OperationalError:
            # The database is away, which says nothing about this asset.
            raise
        except Exception as error:
            self._failed.append(asset.asset_id)
            structlog.get_logger("ai-worker").error(
                "asset.embedding.failed",
                service="ai-worker",
                assetId=asset.asset_id,
                errorCode=type(error).__name__,
            )
        return True


async def serve_asset_search(
    redis_url: str, database_url: str, models: Path, stop: asyncio.Event
) -> None:
    store = PostgresAssetSearchStore(database_url)
    embedder = OnnxAssetEmbedder(models)
    sweep = AssetSweep(store, embedder)
    # One inference at a time. A search waits for one asset at most, because the lock is fair.
    inference = asyncio.Lock()

    async def handle(envelope: dict[str, Any], _processes: object) -> str | tuple[str, str]:
        async with inference:
            await asyncio.to_thread(embed_query, store, embedder, str(envelope["jobId"]))
        return "complete"

    consumer = BullMqConsumer(
        redis_url, database_url, QUERY_QUEUE, 30_000, handle, store.validate_query_job
    )

    async def answer() -> None:
        # Waits for a job in Redis for seconds, so the sweep cannot be in the same loop.
        if (await consumer.consume_one()).get("result") == "idle":
            await _pause(stop, IDLE_SECONDS)

    async def index() -> None:
        async with inference:
            found = await asyncio.to_thread(sweep.step)
        if not found:
            await _pause(stop, SWEEP_SECONDS)

    async def expire() -> None:
        # The text of a person is not kept, however much there is to index. So this has its own
        # loop, and it does not wait for an inference.
        await asyncio.to_thread(store.delete_expired_queries)
        await _pause(stop, PRUNE_SECONDS)

    try:
        async with asyncio.TaskGroup() as group:
            group.create_task(_repeat(answer, stop))
            group.create_task(_repeat(index, stop))
            group.create_task(_repeat(expire, stop))
    finally:
        await consumer.close()


async def _repeat(step: Callable[[], Awaitable[None]], stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            await step()
        except Exception as error:
            # An outage of Redis or PostgreSQL. Its message can hold connection details.
            structlog.get_logger("ai-worker").error(
                "asset.search.unavailable", service="ai-worker", errorCode=type(error).__name__
            )
            await _pause(stop, RETRY_SECONDS)


async def _pause(stop: asyncio.Event, seconds: float) -> None:
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=seconds)
