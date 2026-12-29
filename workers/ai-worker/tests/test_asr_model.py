"""ASR model acquisition against a local HTTP server; waits are recorded, never slept."""

from __future__ import annotations

import hashlib
import os
import socket
import struct
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from editagent_ai_worker.domain.analysis.transcription import TranscriptionError
from editagent_ai_worker.infrastructure import asr_model

WEIGHTS = b"pinned weights" * 10_000
CONTENT = {"vocabulary.txt": b"pinned vocabulary", "model.bin": WEIGHTS}
REVISION = "0" * 40
MODEL_PATH = f"/Systran/faster-whisper-tiny/resolve/{REVISION}/model.bin"

# A status code, "cut" (body ends early), "reset" (connection reset) or a complete body.
Outcome = int | str | bytes


class ModelServer(ThreadingHTTPServer):
    """Scripts the answers for model.bin, then serves the pinned bytes."""

    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.outcomes: list[Outcome] = []
        self.requests: list[str] = []
        self.sleeps: list[float] = []


class Handler(BaseHTTPRequestHandler):
    server: ModelServer

    def do_GET(self) -> None:
        self.server.requests.append(self.path)
        name = self.path.rsplit("/", 1)[1]
        body = CONTENT[name]
        outcome: Outcome = body
        if name == "model.bin" and self.server.outcomes:
            outcome = self.server.outcomes.pop(0)
        if isinstance(outcome, int):
            self.send_error(outcome)
            return
        if outcome == "reset":
            # Zero linger turns the close into a TCP reset.
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            self.connection.close()
            return
        sent = body[:-100] if isinstance(outcome, str) else outcome
        self.send_response(200)
        self.send_header("Content-Length", str(len(body if outcome == "cut" else sent)))
        self.end_headers()
        self.wfile.write(sent)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModelServer]:
    def pin(name: str) -> tuple[int, str]:
        return len(CONTENT[name]), hashlib.sha256(CONTENT[name]).hexdigest()

    with ModelServer() as running:
        monkeypatch.setattr(asr_model, "MODEL_HOST", f"http://127.0.0.1:{running.server_port}")
        monkeypatch.setattr(asr_model, "COMMON", {"vocabulary.txt": pin("vocabulary.txt")})
        monkeypatch.setattr(
            asr_model,
            "MODELS",
            {"tiny": {"revision": REVISION, "files": {"model.bin": pin("model.bin")}}},
        )
        monkeypatch.setenv("no_proxy", "127.0.0.1")
        monkeypatch.setattr("time.sleep", running.sleeps.append)
        thread = threading.Thread(target=running.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        yield running
        running.shutdown()
        thread.join()


def model_requests(server: ModelServer) -> int:
    return server.requests.count(MODEL_PATH)


def test_verified_model_is_downloaded_once(server: ModelServer, tmp_path: Path) -> None:
    root = tmp_path / "models"
    asr_model.acquire(root, "tiny")
    assert {file.name: file.read_bytes() for file in (root / "tiny").iterdir()} == CONTENT
    assert os.listdir(root) == ["tiny"]
    assert len(server.requests) == len(CONTENT)
    asr_model.acquire(root, "tiny")
    assert len(server.requests) == len(CONTENT)
    assert server.sleeps == []


@pytest.mark.parametrize("failure", [500, 503, 520, 429, "cut", "reset"])
def test_transient_failure_is_retried(
    server: ModelServer, tmp_path: Path, capsys: pytest.CaptureFixture[str], failure: Outcome
) -> None:
    server.outcomes = [failure, failure]
    asr_model.acquire(tmp_path, "tiny")
    assert (tmp_path / "tiny" / "model.bin").read_bytes() == WEIGHTS
    assert os.listdir(tmp_path) == ["tiny"]
    assert model_requests(server) == 3
    # Files that already arrived are not requested again.
    assert len(server.requests) == 4
    assert server.sleeps == [2, 5]
    lines = capsys.readouterr().err.splitlines()
    assert len(lines) == 2
    assert lines[0].startswith("ASR model tiny/model.bin download attempt 1/5 failed: ")
    assert lines[0].endswith("; retrying in 2s")
    assert "attempt 2/5" in lines[1] and lines[1].endswith("; retrying in 5s")


def test_retries_are_bounded(server: ModelServer, tmp_path: Path) -> None:
    server.outcomes = [503] * 10
    with pytest.raises(
        TranscriptionError, match=r"tiny/model\.bin download failed after 5 attempts: .*503"
    ):
        asr_model.acquire(tmp_path, "tiny")
    assert model_requests(server) == 5
    assert server.sleeps == [2, 5, 15, 30]
    assert os.listdir(tmp_path) == []


@pytest.mark.parametrize("status", [401, 403, 404, 410])
def test_permanent_status_is_not_retried(server: ModelServer, tmp_path: Path, status: int) -> None:
    server.outcomes = [status]
    with pytest.raises(OSError, match=str(status)):
        asr_model.acquire(tmp_path, "tiny")
    assert model_requests(server) == 1
    assert server.sleeps == []
    assert os.listdir(tmp_path) == []


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (b"X" + WEIGHTS[1:], "checksum mismatch"),
        (WEIGHTS + b"x", "exceeds pinned size"),
        (WEIGHTS[:-1], "pinned size is"),
    ],
    ids=["hash", "oversized", "complete-but-short"],
)
def test_wrong_bytes_are_not_retried(
    server: ModelServer, tmp_path: Path, body: bytes, message: str
) -> None:
    server.outcomes = [body]
    with pytest.raises(TranscriptionError, match=message):
        asr_model.acquire(tmp_path, "tiny")
    assert model_requests(server) == 1
    assert server.sleeps == []
    assert os.listdir(tmp_path) == []


def test_wrong_bytes_after_a_retry_fail_closed(server: ModelServer, tmp_path: Path) -> None:
    server.outcomes = [503, b"X" + WEIGHTS[1:]]
    with pytest.raises(TranscriptionError, match="checksum mismatch"):
        asr_model.acquire(tmp_path, "tiny")
    assert model_requests(server) == 2
    assert os.listdir(tmp_path) == []
