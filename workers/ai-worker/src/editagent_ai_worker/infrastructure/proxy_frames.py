"""Sampled upright frames from the verified proxy, streamed so that no copy reaches the disk.

The input is always the US-128 proxy that the media worker's sandbox encoded, never the uploaded
file. It is read twice: once to check its SHA-256 before a decoder sees a byte, and once to decode.
The second read is hashed as well, so the decoded bytes are the verified ones.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Protocol

import av

from editagent_ai_worker.domain.analysis.faces import MAX_DURATION_US, InvalidVideo, VideoFrame

# Thirty minutes at the proxy recipe's 4 Mbit/s and 30 frames per second, with headroom.
MAX_PROXY_BYTES = 1024**3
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


class _Verified:
    """Counts and hashes what passes through. It has no seek, so the decoder reads it once."""

    def __init__(self, stream: ByteStream, check: Callable[[], None]) -> None:
        self._stream = stream
        self._check = check
        self._digest = hashlib.sha256()
        self._size = 0

    def read(self, size: int = -1) -> bytes:
        self._check()
        block = self._stream.read(_BLOCK if size < 0 else size)
        self._size += len(block)
        if self._size > MAX_PROXY_BYTES:
            raise InvalidVideo("Proxy exceeds the analysis bound")
        self._digest.update(block)
        return block

    def finish(self, sha256: str) -> None:
        while self.read(_BLOCK):
            pass
        if self._digest.hexdigest() != sha256:
            raise InvalidVideo("Proxy identity mismatch")


def proxy_frames(
    open_stream: Callable[[], ByteStream],
    proxy: ProxyIdentity,
    interval_us: int,
    check: Callable[[], None],
) -> Iterator[VideoFrame]:
    """The first frame at or after each multiple of `interval_us`.

    `check` runs before every read and frame and raises to stop. The result may only be used after
    the iterator ends: the last step is the second identity check.
    """
    if not (0 < proxy.width <= MAX_PROXY_SIDE and 0 < proxy.height <= MAX_PROXY_SIDE) or (
        proxy.width * proxy.height > MAX_PROXY_PIXELS
    ):
        raise InvalidVideo("Unsupported proxy size")
    stream = open_stream()
    try:
        _Verified(stream, check).finish(proxy.sha256)
    finally:
        stream.close()
    stream = open_stream()
    try:
        verified = _Verified(stream, check)
        try:
            yield from _decoded(verified, proxy, interval_us, check)
        except av.FFmpegError as exc:
            raise InvalidVideo("Proxy could not be decoded") from exc
        verified.finish(proxy.sha256)
    finally:
        stream.close()


def _decoded(
    source: _Verified, proxy: ProxyIdentity, interval_us: int, check: Callable[[], None]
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
