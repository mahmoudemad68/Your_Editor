"""Sampled upright frames from the verified proxy.

The input is always the US-128 proxy that the media worker's sandbox encoded, never the uploaded
file. It is downloaded once, into a file without a name, and its SHA-256 is checked before a decoder
sees a byte. The decoder then reads that same open file, so storage that changes its answer cannot
put other bytes in front of it.
"""

from __future__ import annotations

import hashlib
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Protocol

import av

from editagent_ai_worker.domain.analysis.faces import (
    MAX_DURATION_US,
    MAX_PROXY_BYTES,
    InvalidVideo,
    VideoFrame,
)

# Thirty minutes at the proxy recipe's 30 frames per second, with headroom.
MAX_PROXY_FRAMES = MAX_DURATION_US // 1_000_000 * 30 + 60
MAX_PROXY_SIDE = 4096
MAX_PROXY_PIXELS = 540 * MAX_PROXY_SIDE
_BLOCK = 1024 * 1024


class ByteStream(Protocol):
    def read(self, size: int, /) -> bytes: ...

    def close(self) -> None: ...


@dataclass(frozen=True)
class ProxyIdentity:
    sha256: str
    width: int
    height: int


class _Staged:
    """The verified file as the decoder sees it: read once from the start, without a seek."""

    def __init__(self, file: IO[bytes], check: Callable[[], None]) -> None:
        self._file = file
        self._check = check

    def read(self, size: int = -1) -> bytes:
        self._check()
        return self._file.read(_BLOCK if size < 0 else size)


def _stage(
    open_stream: Callable[[], ByteStream], file: IO[bytes], sha256: str, check: Callable[[], None]
) -> None:
    digest, size = hashlib.sha256(), 0
    stream = open_stream()
    try:
        while True:
            check()
            block = stream.read(_BLOCK)
            if not block:
                break
            size += len(block)
            if size > MAX_PROXY_BYTES:
                raise InvalidVideo("Proxy exceeds the analysis bound")
            digest.update(block)
            file.write(block)
    finally:
        stream.close()
    if digest.hexdigest() != sha256:
        raise InvalidVideo("Proxy identity mismatch")
    file.seek(0)


def proxy_frames(
    open_stream: Callable[[], ByteStream],
    proxy: ProxyIdentity,
    interval_us: int,
    check: Callable[[], None],
    scratch: Path | None = None,
) -> Iterator[VideoFrame]:
    """The first frame at or after each multiple of `interval_us`.

    `check` runs before every read and frame and raises to stop. The proxy is staged on the file
    system of `scratch`, which needs room for `MAX_PROXY_BYTES`. The system frees that room when
    this process ends, however it ends.
    """
    if not (0 < proxy.width <= MAX_PROXY_SIDE and 0 < proxy.height <= MAX_PROXY_SIDE) or (
        proxy.width * proxy.height > MAX_PROXY_PIXELS
    ):
        raise InvalidVideo("Unsupported proxy size")
    with tempfile.TemporaryFile(dir=scratch) as file:
        _stage(open_stream, file, proxy.sha256, check)
        try:
            yield from _decoded(_Staged(file, check), proxy, interval_us, check)
        except av.FFmpegError as exc:
            raise InvalidVideo("Proxy could not be decoded") from exc


def _decoded(
    source: _Staged, proxy: ProxyIdentity, interval_us: int, check: Callable[[], None]
) -> Iterator[VideoFrame]:
    # One fixed container and codec, and no protocol the file could open by itself.
    with av.open(
        source, mode="r", format="mov", options={"protocol_whitelist": "none"}
    ) as container:
        if len(container.streams.video) != 1:
            raise InvalidVideo("Proxy must have one video stream")
        video = container.streams.video[0]
        context = video.codec_context
        if context.name != "h264" or (context.width, context.height) != (proxy.width, proxy.height):
            raise InvalidVideo("Proxy differs from its declared format")
        video.thread_type = "AUTO"
        count, next_us, previous_us = 0, 0, -1
        for frame in container.decode(video):
            check()
            count += 1
            if count > MAX_PROXY_FRAMES:
                raise InvalidVideo("Proxy exceeds the analysis bound")
            if frame.pts is None or frame.time_base is None:
                raise InvalidVideo("Proxy frame has no time")
            at_us = int(frame.pts * frame.time_base * 1_000_000)
            if at_us <= previous_us or at_us > MAX_DURATION_US:
                raise InvalidVideo("Proxy frame times are invalid")
            previous_us = at_us
            if at_us < next_us:
                continue
            # The proxy is already upright. Boxes found on a frame that still asks for a rotation
            # would be in the wrong coordinates.
            if frame.rotation != 0 or (frame.width, frame.height) != (proxy.width, proxy.height):
                raise InvalidVideo("Proxy frame is not upright or changes size")
            next_us = (at_us // interval_us + 1) * interval_us
            pixels = frame.to_ndarray(format="rgb24")
            yield VideoFrame(at_us, frame.width, frame.height, pixels.tobytes())
        # A decoder can stop early without an error. The rest of the video is then not "no faces".
        if count == 0 or count != video.frames:
            raise InvalidVideo("Proxy frames are missing")
