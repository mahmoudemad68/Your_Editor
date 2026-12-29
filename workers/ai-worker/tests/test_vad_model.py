"""Model acquisition without network access: every transport and wait is simulated."""

from __future__ import annotations

import hashlib
import http.client
import io
import ssl
import urllib.error
from email.message import Message
from pathlib import Path

import pytest

from editagent_ai_worker.domain.analysis.voice_activity import VadModelError
from editagent_ai_worker.infrastructure import vad_model

GRAPH = b"pinned graph bytes" * 100
TAMPERED = b"X" + GRAPH[1:]


class Transport:
    """Answers each request with the next scripted outcome; an unscripted request fails."""

    def __init__(self) -> None:
        self.outcomes: list[bytes | Exception] = []
        self.requests: list[str] = []
        self.sleeps: list[float] = []

    def urlopen(self, url: str, timeout: int) -> io.BytesIO:
        assert timeout == 60
        self.requests.append(url)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return io.BytesIO(outcome)


@pytest.fixture
def transport(monkeypatch: pytest.MonkeyPatch) -> Transport:
    fake = Transport()
    monkeypatch.setattr(vad_model, "MODEL_SIZE", len(GRAPH))
    monkeypatch.setattr(vad_model, "MODEL_SHA256", hashlib.sha256(GRAPH).hexdigest())
    monkeypatch.setattr(vad_model, "packaged_model_path", lambda: None)
    monkeypatch.setattr("urllib.request.urlopen", fake.urlopen)
    monkeypatch.setattr("time.sleep", fake.sleeps.append)
    return fake


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(vad_model.MODEL_URL, code, "simulated", Message(), None)


def assert_nothing_published(root: Path) -> None:
    assert list(root.iterdir()) == []


def test_locked_package_ships_the_pinned_graph() -> None:
    # Real files, no fakes: a faster-whisper upgrade that drops or changes the graph fails here
    # instead of silently returning setup to the network.
    packaged = vad_model.packaged_model_path()
    assert packaged is not None
    vad_model.verify_model(packaged)


def test_package_copy_needs_no_network(
    transport: Transport, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    packaged = tmp_path / "packaged.onnx"
    packaged.write_bytes(GRAPH)
    monkeypatch.setattr(vad_model, "packaged_model_path", lambda: packaged)
    destination = tmp_path / "venv" / "graph.onnx"
    assert vad_model.acquire_model(destination) == destination
    assert destination.read_bytes() == GRAPH
    assert destination.stat().st_mode & 0o777 == 0o644
    assert list(destination.parent.iterdir()) == [destination]
    assert transport.requests == []


def test_tampered_package_copy_fails_closed(
    transport: Transport, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    packaged = tmp_path / "packaged.onnx"
    packaged.write_bytes(TAMPERED)
    monkeypatch.setattr(vad_model, "packaged_model_path", lambda: packaged)
    root = tmp_path / "venv"
    with pytest.raises(VadModelError, match="integrity"):
        vad_model.acquire_model(root / "graph.onnx")
    assert_nothing_published(root)
    assert transport.requests == []


def test_existing_file_with_a_bad_hash_fails_closed(transport: Transport, tmp_path: Path) -> None:
    destination = tmp_path / "graph.onnx"
    destination.write_bytes(TAMPERED)
    with pytest.raises(VadModelError, match="integrity"):
        vad_model.acquire_model(destination)
    # Unknown bytes are neither used nor replaced.
    assert destination.read_bytes() == TAMPERED
    assert transport.requests == []


@pytest.mark.parametrize(
    "failure",
    [
        http_error(503),
        http_error(429),
        TimeoutError("simulated"),
        ConnectionResetError("simulated"),
        urllib.error.URLError(TimeoutError("simulated")),
        http.client.RemoteDisconnected("simulated"),
        GRAPH[:-1],
    ],
    ids=["503", "429", "timeout", "reset", "connect-timeout", "disconnected", "truncated"],
)
def test_transient_failure_is_retried(
    transport: Transport, tmp_path: Path, failure: bytes | Exception
) -> None:
    transport.outcomes = [failure, failure, GRAPH]
    destination = tmp_path / "graph.onnx"
    vad_model.acquire_model(destination)
    assert destination.read_bytes() == GRAPH
    assert transport.requests == [vad_model.MODEL_URL] * 3
    assert transport.sleeps == [2, 5]
    assert list(tmp_path.iterdir()) == [destination]


def test_retries_are_bounded(transport: Transport, tmp_path: Path) -> None:
    transport.outcomes = [http_error(503) for _ in range(10)]
    with pytest.raises(VadModelError, match="failed after 5 attempts.*503"):
        vad_model.acquire_model(tmp_path / "graph.onnx")
    assert len(transport.requests) == 5
    assert transport.sleeps == [2, 5, 15, 30]
    assert_nothing_published(tmp_path)


@pytest.mark.parametrize("body", [TAMPERED, GRAPH + b"x"], ids=["hash", "oversized"])
def test_wrong_download_is_not_retried(transport: Transport, tmp_path: Path, body: bytes) -> None:
    transport.outcomes = [body, GRAPH]
    with pytest.raises(VadModelError):
        vad_model.acquire_model(tmp_path / "graph.onnx")
    assert len(transport.requests) == 1
    assert transport.sleeps == []
    assert_nothing_published(tmp_path)


def test_wrong_bytes_after_a_retry_fail_closed(transport: Transport, tmp_path: Path) -> None:
    transport.outcomes = [http_error(503), TAMPERED, GRAPH]
    with pytest.raises(VadModelError, match="integrity"):
        vad_model.acquire_model(tmp_path / "graph.onnx")
    assert len(transport.requests) == 2
    assert_nothing_published(tmp_path)


@pytest.mark.parametrize(
    "failure",
    [http_error(404), urllib.error.URLError(ssl.SSLCertVerificationError("simulated"))],
    ids=["404", "certificate"],
)
def test_permanent_failure_is_not_retried(
    transport: Transport, tmp_path: Path, failure: urllib.error.URLError
) -> None:
    transport.outcomes = [failure, GRAPH]
    with pytest.raises(type(failure)):
        vad_model.acquire_model(tmp_path / "graph.onnx")
    assert len(transport.requests) == 1
    assert transport.sleeps == []
    assert_nothing_published(tmp_path)
