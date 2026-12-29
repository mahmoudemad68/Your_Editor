"""The sweep and the queries of the asset search, and the real embedding models."""

from __future__ import annotations

import asyncio
import itertools
import socket
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, NoReturn

import numpy as np
import psycopg
import pytest
from structlog.testing import capture_logs

from editagent_ai_worker.application.asset_search import embed_query
from editagent_ai_worker.composition import asset_search
from editagent_ai_worker.composition.asset_search import AssetSweep, serve_asset_search
from editagent_ai_worker.domain.asset_search import (
    FRAME_BYTES,
    FRAME_SIDE,
    EmbeddingModel,
    PendingAsset,
    PendingQuery,
    Vector,
    asset_text,
)
from editagent_ai_worker.infrastructure.asset_search_store import QUERY_LIFETIME_MS
from editagent_ai_worker.infrastructure.embedding_model import (
    PICTURE_MODEL,
    TEXT_MODEL,
    verify_embedding_models,
)
from editagent_ai_worker.infrastructure.onnx_embedder import OnnxAssetEmbedder

ROOT = Path(__file__).resolve().parents[3]
TEXT = EmbeddingModel("text", "a" * 40)
PICTURE = EmbeddingModel("picture", "b" * 40)


def asset(asset_id: str, *, text: bool = True, picture: bool = False) -> PendingAsset:
    return PendingAsset(
        asset_id=asset_id,
        category="broll",
        name=asset_id,
        description=None,
        tags=(),
        moods=(),
        needs_text=text,
        needs_picture=picture,
    )


class Embedder:
    text_model = TEXT
    picture_model = PICTURE

    def __init__(self, broken: str | None = None) -> None:
        self.broken = broken
        self.calls: list[tuple[str, object]] = []

    def text(self, value: str) -> Vector:
        self.calls.append(("text", value))
        if self.broken is not None and self.broken in value:
            raise ValueError("private asset text")
        return [1.0]

    def picture_query(self, value: str) -> Vector:
        self.calls.append(("picture_query", value))
        return [2.0]

    def picture(self, pixels: bytes) -> Vector:
        self.calls.append(("picture", pixels))
        return [3.0]


class Store:
    def __init__(self, assets: Sequence[PendingAsset] = ()) -> None:
        self.assets = list(assets)
        self.saved: list[tuple[object, ...]] = []
        self.queries: dict[str, PendingQuery] = {}
        self.cleanups = 0
        self.outage = False

    def next_asset(
        self, text: EmbeddingModel, picture: EmbeddingModel, skip: Sequence[str]
    ) -> PendingAsset | None:
        assert (text, picture) == (TEXT, PICTURE)
        done = {row[1] for row in self.saved}
        return next(
            (a for a in self.assets if a.asset_id not in done and a.asset_id not in skip), None
        )

    def frame(self, asset_id: str) -> bytes:
        return f"frame of {asset_id}".encode()

    def save_text(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None:
        if self.outage:
            raise psycopg.OperationalError("connection details")
        self.saved.append(("text", asset_id, model, vector))

    def save_picture(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None:
        self.saved.append(("picture", asset_id, model, vector))

    def query(self, query_id: str) -> PendingQuery | None:
        return self.queries.get(query_id)

    def answer_query(
        self,
        query_id: str,
        text: tuple[EmbeddingModel, Vector],
        picture: tuple[EmbeddingModel, Vector] | None,
    ) -> None:
        del self.queries[query_id]
        self.saved.append(("query", query_id, text, picture))

    def delete_expired_queries(self) -> None:
        self.cleanups += 1


def test_asset_text_states_the_category_and_reads_tags_as_words() -> None:
    full = PendingAsset(
        asset_id="1",
        category="music",
        name="Rise",
        description="A slow build.",
        tags=("slow-build", "piano"),
        moods=("calm",),
        needs_text=True,
        needs_picture=False,
    )
    assert asset_text(full) == "Music: Rise. calm, slow build, piano. A slow build."
    assert asset_text(asset("Fog")) == "Video background: Fog."


def test_sweep_computes_only_what_an_asset_lacks() -> None:
    store = Store([asset("both", picture=True), asset("picture", text=False, picture=True)])
    sweep = AssetSweep(store, Embedder())
    assert [sweep.step(), sweep.step(), sweep.step()] == [True, True, False]
    assert store.saved == [
        ("text", "both", TEXT, [1.0]),
        ("picture", "both", PICTURE, [3.0]),
        ("picture", "picture", PICTURE, [3.0]),
    ]


def test_an_asset_that_fails_does_not_stop_the_ones_behind_it() -> None:
    store = Store([asset("bad"), asset("good")])
    sweep = AssetSweep(store, Embedder(broken="bad"))
    with capture_logs() as logs:
        assert [sweep.step(), sweep.step(), sweep.step()] == [True, True, False]
    assert [row[1] for row in store.saved] == ["good"]
    assert logs == [
        {
            "event": "asset.embedding.failed",
            "log_level": "error",
            "service": "ai-worker",
            "assetId": "bad",
            "errorCode": "ValueError",
        }
    ]


def test_an_outage_is_not_the_fault_of_the_asset() -> None:
    store = Store([asset("one")])
    sweep = AssetSweep(store, Embedder())
    store.outage = True
    with pytest.raises(psycopg.OperationalError):
        sweep.step()
    store.outage = False
    assert sweep.step() is True
    assert [row[1] for row in store.saved] == ["one"]


def test_a_query_gets_a_picture_vector_only_when_its_category_has_pictures() -> None:
    store, embedder = Store(), Embedder()
    store.queries = {"broll": PendingQuery("sea", True), "music": PendingQuery("calm", False)}
    for query in ("broll", "music", "deleted", "music"):
        embed_query(store, embedder, query)
    assert store.saved == [
        ("query", "broll", (TEXT, [1.0]), (PICTURE, [2.0])),
        ("query", "music", (TEXT, [1.0]), None),
    ]
    assert embedder.calls == [("text", "sea"), ("picture_query", "sea"), ("text", "calm")]


class Backlog(Store):
    """Always has another asset to index, so the sweep is never idle."""

    def __init__(self) -> None:
        super().__init__()
        self.numbers = itertools.count()
        self.outages = 0

    def next_asset(
        self, text: EmbeddingModel, picture: EmbeddingModel, skip: Sequence[str]
    ) -> PendingAsset | None:
        return asset(str(next(self.numbers)))

    def delete_expired_queries(self) -> None:
        if self.outages > 0:
            self.outages -= 1
            raise psycopg.OperationalError("connection details")
        super().delete_expired_queries()

    def validate_query_job(self, envelope: dict[str, Any]) -> None:
        raise AssertionError("There is no job")


class NoJobs:
    def __init__(self, *_args: object) -> None: ...

    async def consume_one(self) -> dict[str, str]:
        return {"result": "idle"}

    async def close(self) -> None: ...


async def serve_until(
    monkeypatch: pytest.MonkeyPatch, store: Backlog, embedder: Embedder, done: Callable[[], bool]
) -> bool:
    """Runs the loops of the worker with a backlog that never ends."""
    monkeypatch.setattr(asset_search, "PostgresAssetSearchStore", lambda _url: store)
    monkeypatch.setattr(asset_search, "OnnxAssetEmbedder", lambda _models: embedder)
    monkeypatch.setattr(asset_search, "BullMqConsumer", NoJobs)
    monkeypatch.setattr(asset_search, "PRUNE_SECONDS", 0.02)
    monkeypatch.setattr(asset_search, "RETRY_SECONDS", 0.02)
    stop = asyncio.Event()
    serving = asyncio.create_task(serve_asset_search("redis", "postgres", Path("models"), stop))
    deadline = time.monotonic() + 10
    while not done() and time.monotonic() < deadline:
        await asyncio.sleep(0.01)
    reached = done()
    stop.set()
    if isinstance(embedder, StuckEmbedder):
        embedder.release.set()
    await serving
    return reached


class StuckEmbedder(Embedder):
    def __init__(self) -> None:
        super().__init__()
        self.release = threading.Event()

    def text(self, value: str) -> Vector:
        self.release.wait(30)
        return super().text(value)


def test_qa_412_1_queries_expire_while_the_backlog_never_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Backlog()
    assert asyncio.run(
        serve_until(
            monkeypatch, store, Embedder(), lambda: store.cleanups >= 3 and len(store.saved) >= 3
        )
    )


def test_qa_412_1_queries_expire_while_one_inference_hangs(monkeypatch: pytest.MonkeyPatch) -> None:
    store = Backlog()
    assert asyncio.run(
        serve_until(monkeypatch, store, StuckEmbedder(), lambda: store.cleanups >= 3)
    )


def test_qa_412_1_an_outage_does_not_end_the_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    store = Backlog()
    store.outages = 2
    with capture_logs() as logs:
        assert asyncio.run(serve_until(monkeypatch, store, Embedder(), lambda: store.cleanups >= 1))
    assert [log["errorCode"] for log in logs] == ["OperationalError"] * 2
    assert "connection details" not in str(logs)


def test_qa_412_1_the_schedule_keeps_the_documented_ten_minutes() -> None:
    # Room for one failed attempt: 3 s to connect, 3 s for the statement, and the pause after it.
    worst = (
        QUERY_LIFETIME_MS / 1000 + asset_search.PRUNE_SECONDS + 2 * 6 + asset_search.RETRY_SECONDS
    )
    assert worst <= 600


# The real models, from the build step of this package.


@pytest.fixture(scope="module")
def real() -> OnnxAssetEmbedder:
    return OnnxAssetEmbedder(verify_embedding_models(ROOT / ".local/embedding-models"))


@pytest.fixture
def offline(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_args: object) -> NoReturn:
        raise AssertionError("The embedder opened a network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)


def plain(red: int, green: int, blue: int) -> bytes:
    return bytes((red, green, blue)) * (FRAME_SIDE * FRAME_SIDE)


def cosine(left: Vector, right: Vector) -> float:
    return float(np.dot(np.array(left), np.array(right)))


@pytest.mark.usefixtures("offline")
def test_real_vectors_have_the_stored_shape_and_do_not_change(real: OnnxAssetEmbedder) -> None:
    assert (real.text_model, real.picture_model) == (TEXT_MODEL, PICTURE_MODEL)
    makers: tuple[Callable[[], Vector], ...] = (
        lambda: real.text("موسيقى هادئة"),
        lambda: real.picture_query("calm sea"),
        lambda: real.picture(plain(10, 20, 200)),
        # Longer than the model reads.
        lambda: real.text("word " * 5_000),
        lambda: real.picture_query("word " * 5_000),
    )
    for make in makers:
        vector = make()
        assert len(vector) == 768
        assert np.linalg.norm(vector) == pytest.approx(1, abs=1e-6)
        assert vector == make()


@pytest.mark.usefixtures("offline")
def test_real_text_model_compares_arabic_with_english(real: OnnxAssetEmbedder) -> None:
    calm, tense = real.text("calm relaxing music"), real.text("a loud alarm")
    arabic = real.text("موسيقى هادئة ومريحة")
    assert cosine(arabic, calm) > cosine(arabic, tense) + 0.3


@pytest.mark.usefixtures("offline")
@pytest.mark.parametrize("query", ["a plain blue background", "خلفية زرقاء"])
def test_real_picture_model_compares_a_query_with_pixels(
    real: OnnxAssetEmbedder, query: str
) -> None:
    text = real.picture_query(query)
    blue, red = real.picture(plain(0, 0, 255)), real.picture(plain(255, 0, 0))
    assert cosine(text, blue) > cosine(text, red)


def test_a_frame_of_another_size_is_refused(real: OnnxAssetEmbedder) -> None:
    with pytest.raises(ValueError, match="another size"):
        real.picture(bytes(FRAME_BYTES - 1))
