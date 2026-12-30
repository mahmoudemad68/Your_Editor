"""Acquisition of the pinned embedding models against a local HTTP server.

test_asr_model.py covers the retries of the shared download."""

from __future__ import annotations

import hashlib
import os
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from editagent_ai_worker.domain.asset_search import EmbeddingModelError
from editagent_ai_worker.infrastructure import embedding_model
from editagent_ai_worker.infrastructure.embedding_model import PinnedFile

REVISION = "0" * 40
CONTENT = {
    "text.onnx": ("org/text", "onnx/quantized.onnx", b"text weights" * 10_000),
    "picture.onnx": ("org/picture", "onnx/vision.onnx", b"picture weights" * 10_000),
}


class ModelServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.bodies = {
            f"/{repository}/resolve/{REVISION}/{path}": body
            for repository, path, body in CONTENT.values()
        }
        self.requests: list[str] = []


class Handler(BaseHTTPRequestHandler):
    server: ModelServer

    def do_GET(self) -> None:
        self.server.requests.append(self.path)
        body = self.server.bodies[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModelServer]:
    files = {
        name: PinnedFile(repository, REVISION, path, len(body), hashlib.sha256(body).hexdigest())
        for name, (repository, path, body) in CONTENT.items()
    }
    with ModelServer() as running:
        host = f"http://127.0.0.1:{running.server_port}"
        monkeypatch.setattr(embedding_model, "MODEL_HOST", host)
        monkeypatch.setattr(embedding_model, "FILES", files)
        monkeypatch.setenv("no_proxy", "127.0.0.1")
        thread = threading.Thread(target=running.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        yield running
        running.shutdown()
        thread.join()


def test_verified_models_are_downloaded_once(server: ModelServer, tmp_path: Path) -> None:
    root = tmp_path / "models"
    embedding_model.acquire(root)
    embedding_model.acquire(root)
    assert server.requests == list(server.bodies)
    assert os.listdir(root) == ["v1"]
    directory = embedding_model.verify_embedding_models(root)
    assert {file.name: file.read_bytes() for file in directory.iterdir()} == {
        name: body for name, (_, _, body) in CONTENT.items()
    }


def test_other_bytes_of_the_pinned_size_are_never_published(
    server: ModelServer, tmp_path: Path
) -> None:
    path = next(iter(server.bodies))
    server.bodies[path] = b"x" * len(server.bodies[path])
    with pytest.raises(EmbeddingModelError, match=r"text\.onnx checksum mismatch"):
        embedding_model.acquire(tmp_path)
    assert os.listdir(tmp_path) == []


@pytest.mark.parametrize("damage", ["changed", "shorter", "missing", "link", "directory link"])
def test_damaged_models_are_refused(server: ModelServer, tmp_path: Path, damage: str) -> None:
    root = tmp_path / "models"
    embedding_model.acquire(root)
    directory = root / "v1"
    file = directory / "picture.onnx"
    body = file.read_bytes()
    if damage == "changed":
        file.write_bytes(b"y" + body[1:])
    elif damage == "shorter":
        file.write_bytes(body[:-1])
    elif damage == "directory link":
        directory.rename(tmp_path / "elsewhere")
        directory.symlink_to(tmp_path / "elsewhere")
    else:
        file.unlink()
        if damage == "link":
            (tmp_path / "copy").write_bytes(body)
            file.symlink_to(tmp_path / "copy")
    with pytest.raises(EmbeddingModelError):
        embedding_model.verify_embedding_models(root)
    # A second setup does not repair it in silence.
    with pytest.raises(EmbeddingModelError):
        embedding_model.acquire(root)


def test_missing_models_are_refused(tmp_path: Path) -> None:
    with pytest.raises(EmbeddingModelError, match="run their setup"):
        embedding_model.verify_embedding_models(tmp_path)


def test_every_real_file_is_pinned_by_commit_and_digest() -> None:
    for file in embedding_model.FILES.values():
        assert len(file.revision) == 40
        assert len(file.sha256) == 64
        assert file.size > 0
    assert embedding_model.MODEL_HOST.startswith("https://")
