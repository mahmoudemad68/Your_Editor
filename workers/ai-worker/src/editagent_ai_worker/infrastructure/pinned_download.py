"""Setup-only download of one pinned file with a bounded retry for transport failures."""

from __future__ import annotations

import hashlib
import http.client
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

RETRY_DELAYS_SECONDS = (2, 5, 15, 30)


def is_transient(error: Exception) -> bool:
    if isinstance(error, urllib.error.HTTPError):
        return error.code in (408, 429) or 500 <= error.code <= 599
    if isinstance(error, urllib.error.URLError):
        return not isinstance(error.reason, ssl.SSLCertVerificationError)
    return isinstance(error, (TimeoutError, ConnectionError, http.client.HTTPException))


def download_once(
    url: str, destination: Path, *, label: str, size: int, timeout: int, failure: type[Exception]
) -> str:
    received = 0
    checksum = hashlib.sha256()
    # urllib honors the configured HTTPS proxy and system/SSL_CERT_FILE trust.
    with (
        destination.open("wb") as output,
        urllib.request.urlopen(url, timeout=timeout) as response,
    ):
        while chunk := response.read(65_536):
            received += len(chunk)
            if received > size:
                raise failure(f"{label} download exceeds pinned size")
            checksum.update(chunk)
            output.write(chunk)
        # Bytes of the declared Content-Length still missing; None when none was declared.
        missing = getattr(response, "length", None)
    if received < size:
        if missing == 0:
            raise failure(f"{label} download is {received} bytes, pinned size is {size}")
        # A cut connection ends the body early without an error from read().
        raise ConnectionError(f"{label} download ended after {received} of {size} bytes")
    return checksum.hexdigest()


def download(
    url: str, destination: Path, *, label: str, size: int, timeout: int, failure: type[Exception]
) -> str:
    """Write `size` bytes to `destination`, a private temporary file, and return their SHA-256.

    Only transient transport failures are retried. The caller must check the digest before it
    publishes the file; wrong bytes raise `failure` at once.
    """
    attempts = len(RETRY_DELAYS_SECONDS) + 1
    for attempt in range(1, attempts + 1):
        try:
            return download_once(
                url, destination, label=label, size=size, timeout=timeout, failure=failure
            )
        except (OSError, http.client.HTTPException) as error:
            if not is_transient(error):
                raise
            if attempt == attempts:
                raise failure(
                    f"{label} download failed after {attempts} attempts: {error}"
                ) from error
            delay = RETRY_DELAYS_SECONDS[attempt - 1]
            print(
                f"{label} download attempt {attempt}/{attempts} failed: {error}; "
                f"retrying in {delay}s",
                file=sys.stderr,
            )
            time.sleep(delay)
    raise AssertionError("unreachable")
