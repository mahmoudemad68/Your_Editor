"""Face detection and tracking ports; integer microseconds and normalized boxes only.

A box is a fraction of the displayed picture: origin at the top left, x to the right, y down,
after the source's rotation has been applied (docs/contracts/face-tracking.md).
A track says "the same face, followed through time". It is not an identity.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Protocol

MAX_DURATION_US = 1_800_000_000  # Existing MediaAsset/SRS thirty-minute limit.
# Thirty minutes at the proxy recipe's 4 Mbit/s, with headroom.
MAX_PROXY_BYTES = 1024**3
MAX_TRACKS = 128  # Schema bound of FaceAnalysis.tracks.
# Below the schema's 108,000. The agent context refuses a document above 8 MiB or 600,000 nodes,
# and one observation costs about 130 bytes and 8 nodes. Five faces for thirty minutes at five
# samples per second still fit.
MAX_OBSERVATIONS = 45_000


class FaceError(Exception):
    """Non-secret failure at the face perception boundary."""


class InvalidVideo(FaceError):
    """Permanent invalid/corrupt/unsupported input or identity mismatch."""


class FaceModelError(FaceError):
    """Model, runtime or configuration failure: do not retry until it is repaired."""


class FaceTimeout(FaceError):
    """Resource deadline exhausted."""


def _integer(value: int, lower: int, upper: int) -> None:
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError("Integer is outside the supported range")


def _fraction(value: float) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("Fraction must be numeric")
    if not math.isfinite(value) or not 0 <= value <= 1:
        raise ValueError("Fraction must be finite and in [0,1]")


@dataclass(frozen=True)
class FaceBox:
    """Edges, not width and height: clipping and averaging then cannot leave the picture."""

    left: float
    top: float
    right: float
    bottom: float

    def __post_init__(self) -> None:
        for value in (self.left, self.top, self.right, self.bottom):
            _fraction(value)
        if not (self.left < self.right and self.top < self.bottom):
            raise ValueError("Face box must have a positive area")


def clipped_box(left: float, top: float, right: float, bottom: float) -> FaceBox | None:
    """The part inside the picture, or None when nothing of it is visible."""
    if not all(math.isfinite(value) for value in (left, top, right, bottom)):
        return None
    left, right = max(0.0, left), min(1.0, right)
    top, bottom = max(0.0, top), min(1.0, bottom)
    return FaceBox(left, top, right, bottom) if left < right and top < bottom else None


@dataclass(frozen=True)
class FaceDetection:
    box: FaceBox
    confidence: float

    def __post_init__(self) -> None:
        _fraction(self.confidence)


@dataclass(frozen=True)
class VideoFrame:
    """One upright picture: packed RGB24 rows without padding."""

    at_us: int
    width: int
    height: int
    rgb: bytes

    def __post_init__(self) -> None:
        _integer(self.at_us, 0, MAX_DURATION_US)
        if self.width < 1 or self.height < 1 or len(self.rgb) != self.width * self.height * 3:
            raise ValueError("Frame bytes do not match its size")


@dataclass(frozen=True)
class FaceTrackingConfiguration:
    sample_interval_us: int
    # A detection at or above this value may start a track. Weaker ones can only continue one.
    start_confidence: float
    min_iou: float
    max_gap_us: int
    min_observations: int
    smoothing_us: int

    def __post_init__(self) -> None:
        # At most ten samples per second: one face for thirty minutes then stays inside the bound.
        _integer(self.sample_interval_us, 100_000, 1_000_000)
        _integer(self.max_gap_us, self.sample_interval_us, 10_000_000)
        _integer(self.min_observations, 1, 1_000)
        _integer(self.smoothing_us, 0, 2_000_000)
        for value in (self.start_confidence, self.min_iou):
            _fraction(value)
            if value == 0:
                raise ValueError("Threshold must be positive")


@dataclass(frozen=True)
class FaceObservation:
    at_us: int
    box: FaceBox
    confidence: float


@dataclass(frozen=True)
class FaceTrack:
    track_id: str
    start_us: int
    end_us: int
    observations: tuple[FaceObservation, ...]

    def __post_init__(self) -> None:
        if not self.observations:
            raise ValueError("Face track needs an observation")
        previous = self.start_us - 1
        for observation in self.observations:
            if observation.at_us <= previous:
                raise ValueError("Face observations must be ordered and inside the track")
            previous = observation.at_us
        if previous >= self.end_us:
            raise ValueError("Face observations must be ordered and inside the track")


@dataclass(frozen=True)
class FaceTracks:
    tracks: tuple[FaceTrack, ...]
    # Tracks left out to respect the output bounds; never silent.
    dropped_tracks: int


@dataclass(frozen=True)
class FaceAnalysis:
    tracks: tuple[FaceTrack, ...]
    dropped_tracks: int
    sampled_frames: int


class IFaceDetector(Protocol):
    """No model or framework objects cross this port."""

    def detect(self, frame: VideoFrame) -> tuple[FaceDetection, ...]: ...


class IFaceTracker(Protocol):
    """Holds the state of one video. Frames must arrive in strictly increasing time order."""

    def update(self, at_us: int, detections: tuple[FaceDetection, ...]) -> None: ...

    def finish(self, duration_us: int) -> FaceTracks: ...
