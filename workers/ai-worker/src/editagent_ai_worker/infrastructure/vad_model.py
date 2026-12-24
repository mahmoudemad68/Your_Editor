"""Explicit setup only: acquire one pinned MIT Silero graph, never download during inference.

The locked faster-whisper wheel ships the pinned graph, so setup copies it from there. The
network is only a fallback for an environment without that file.
"""

from __future__ import annotations

import hashlib
import http.client
import importlib.util
import os
import shutil
import ssl
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from editagent_ai_worker.domain.analysis.voice_activity import VadModelError

MODEL_NAME = "silero-vad"
MODEL_VERSION = "v6-faster-whisper-1.2.1"
MODEL_SHA256 = "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2"
MODEL_SIZE = 1_245_151
MODEL_URL = (
    "https://raw.githubusercontent.com/SYSTRAN/faster-whisper/v1.2.1/"
    "faster_whisper/assets/silero_vad_v6.onnx"
)
TRANSIENT_STATUS = frozenset({408, 429, 500, 502, 503, 504})
RETRY_DELAYS_SECONDS = (2, 5, 15, 30)


def default_model_path() -> Path:
    return Path(sys.prefix) / "share" / "editagent" / "silero_vad_v6.onnx"


def verify_model(path: Path) -> None:
    if path.is_symlink() or not path.is_file() or path.stat().st_size != MODEL_SIZE:
        raise VadModelError("Pinned Silero model is unavailable or invalid; run vad:setup")
    if hashlib.sha256(path.read_bytes()).hexdigest() != MODEL_SHA256:
        raise VadModelError("Silero model integrity check failed")


def packaged_model_path() -> Path | None:
    """The same graph inside the installed faster-whisper wheel, which uv.lock pins by hash."""
    # find_spec locates the package without importing its native runtime.
    spec = importlib.util.find_spec("faster_whisper")
    if spec is None or spec.origin is None:
        return None
    # The bytes are what is pinned, so a venv that links to the uv cache is fine.
    path = (Path(spec.origin).parent / "assets" / "silero_vad_v6.onnx").resolve()
    return path if path.is_file() else None


def is_transient(error: Exception) -> bool:
    if isinstance(error, urllib.error.HTTPError):
        return error.code in TRANSIENT_STATUS
    if isinstance(error, urllib.error.URLError):
        return not isinstance(error.reason, ssl.SSLCertVerificationError)
    return isinstance(error, (TimeoutError, ConnectionError, http.client.HTTPException))


def download_once(destination: Path) -> None:
    # urllib honors the configured HTTPS proxy and system/SSL_CERT_FILE trust.
    with (
        destination.open("wb") as output,
        urllib.request.urlopen(MODEL_URL, timeout=60) as response,
    ):
        size = 0
        while chunk := response.read(65_536):
            size += len(chunk)
            if size > MODEL_SIZE:
                raise VadModelError("Silero download exceeds pinned size")
            output.write(chunk)
    if size < MODEL_SIZE:
        # A cut connection ends the body early without an error from read().
        raise ConnectionError(f"Silero download ended after {size} of {MODEL_SIZE} bytes")


def download(destination: Path) -> None:
    """Retry only transient transport failures. Wrong bytes are never retried or accepted."""
    attempts = len(RETRY_DELAYS_SECONDS) + 1
    for attempt in range(1, attempts + 1):
        try:
            download_once(destination)
            return
        except (OSError, http.client.HTTPException) as error:
            if not is_transient(error):
                raise
            if attempt == attempts:
                raise VadModelError(
                    f"Silero download failed after {attempts} attempts: {error}"
                ) from error
            delay = RETRY_DELAYS_SECONDS[attempt - 1]
            print(
                f"Silero download attempt {attempt}/{attempts} failed: {error}; "
                f"retrying in {delay}s",
                file=sys.stderr,
            )
            time.sleep(delay)


def acquire_model(destination: Path | None = None) -> Path:
    path = default_model_path() if destination is None else destination
    if path.exists() or path.is_symlink():
        verify_model(path)
        print("Silero model source: existing verified file")
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".silero-download-", dir=path.parent)
    os.close(fd)
    temporary = Path(name)
    try:
        packaged = packaged_model_path()
        if packaged is None:
            print("Silero model source: pinned download")
            download(temporary)
        else:
            print("Silero model source: installed faster-whisper package")
            shutil.copyfile(packaged, temporary)
        verify_model(temporary)
        temporary.chmod(0o644)
        # Exclusive destination creation: concurrent setup cannot overwrite unknown bytes.
        try:
            os.link(temporary, path)
        except FileExistsError:
            verify_model(path)
        return path
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    acquire_model()
    print(f"Silero model ready: {MODEL_VERSION} SHA256={MODEL_SHA256}")
