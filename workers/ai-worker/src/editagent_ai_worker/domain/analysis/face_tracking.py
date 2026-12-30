"""Deterministic IoU tracking in the style of ByteTrack, without appearance features.

Each sample is matched in two rounds: confident detections against every open track, then weak
detections against the tracks that were seen in the previous sample and are still unmatched. Weak
detections keep a face alive through a turn or a blur, but never start a track. Neither does a
second box on a face that is already followed: a turned head is often reported twice.
"""

from __future__ import annotations

from dataclasses import dataclass

from editagent_ai_worker.domain.analysis.faces import (
    MAX_OBSERVATIONS,
    MAX_TRACKS,
    FaceBox,
    FaceDetection,
    FaceObservation,
    FaceTrack,
    FaceTrackingConfiguration,
    FaceTracks,
)


def intersection_over_union(a: FaceBox, b: FaceBox) -> float:
    width = min(a.right, b.right) - max(a.left, b.left)
    height = min(a.bottom, b.bottom) - max(a.top, b.top)
    if width <= 0 or height <= 0:
        return 0.0
    shared = width * height
    total = (a.right - a.left) * (a.bottom - a.top) + (b.right - b.left) * (b.bottom - b.top)
    return shared / (total - shared)


# Share of the smaller box. Two people whose boxes overlap this much hide each other, and the second
# track starts as soon as they move apart.
DUPLICATE_OVERLAP = 0.3


def overlap_of_smaller(a: FaceBox, b: FaceBox) -> float:
    width = min(a.right, b.right) - max(a.left, b.left)
    height = min(a.bottom, b.bottom) - max(a.top, b.top)
    if width <= 0 or height <= 0:
        return 0.0
    smaller = min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top))
    return width * height / smaller


@dataclass
class _Track:
    number: int
    observations: list[FaceObservation]

    def predicted(self, at_us: int) -> FaceBox:
        """The last box moved at its last speed, for at most the length of that last step."""
        last = self.observations[-1]
        if len(self.observations) < 2:
            return last.box
        before = self.observations[-2]
        step = last.at_us - before.at_us
        share = min(at_us - last.at_us, step) / step
        a, b = before.box, last.box
        dx = ((b.left + b.right) - (a.left + a.right)) / 2 * share
        dy = ((b.top + b.bottom) - (a.top + a.bottom)) / 2 * share
        # Matching only needs an overlap, so a prediction that leaves the picture stays put.
        if b.left + dx < 0 or b.right + dx > 1:
            dx = 0.0
        if b.top + dy < 0 or b.bottom + dy > 1:
            dy = 0.0
        return FaceBox(b.left + dx, b.top + dy, b.right + dx, b.bottom + dy)


class IouFaceTracker:
    def __init__(self, configuration: FaceTrackingConfiguration) -> None:
        self._configuration = configuration
        self._open: list[_Track] = []
        self._closed: list[_Track] = []
        self._started = 0
        self._dropped = 0
        self._previous_us: int | None = None

    def update(self, at_us: int, detections: tuple[FaceDetection, ...]) -> None:
        previous = self._previous_us
        if previous is not None and at_us <= previous:
            raise ValueError("Samples must arrive in time order")
        settings = self._configuration
        still_open = []
        for track in self._open:
            if at_us - track.observations[-1].at_us > settings.max_gap_us:
                self._close(track)
            else:
                still_open.append(track)
        self._open = still_open

        strong = [d for d in detections if d.confidence >= settings.start_confidence]
        weak = [d for d in detections if d.confidence < settings.start_confidence]
        unmatched, remaining = self._match(at_us, self._open, strong)
        current = [t for t in unmatched if t.observations[-1].at_us == previous]
        self._match(at_us, current, weak)
        followed = [t.observations[-1].box for t in self._open if t.observations[-1].at_us == at_us]
        for detection in remaining:
            if any(overlap_of_smaller(detection.box, b) >= DUPLICATE_OVERLAP for b in followed):
                continue
            followed.append(detection.box)
            self._started += 1
            first = FaceObservation(at_us, detection.box, detection.confidence)
            self._open.append(_Track(self._started, [first]))
        self._previous_us = at_us

    def _match(
        self, at_us: int, tracks: list[_Track], detections: list[FaceDetection]
    ) -> tuple[list[_Track], list[FaceDetection]]:
        """Best overlap first. Equal overlaps go to the older track, then the earlier detection."""
        boxes = [track.predicted(at_us) for track in tracks]
        pairs = sorted(
            (-overlap, t, d)
            for t, box in enumerate(boxes)
            for d, detection in enumerate(detections)
            if (overlap := intersection_over_union(box, detection.box))
            >= self._configuration.min_iou
        )
        used_tracks: set[int] = set()
        used_detections: set[int] = set()
        for _, t, d in pairs:
            if t in used_tracks or d in used_detections:
                continue
            used_tracks.add(t)
            used_detections.add(d)
            tracks[t].observations.append(
                FaceObservation(at_us, detections[d].box, detections[d].confidence)
            )
        return (
            [track for t, track in enumerate(tracks) if t not in used_tracks],
            [detection for d, detection in enumerate(detections) if d not in used_detections],
        )

    def _close(self, track: _Track) -> None:
        if len(track.observations) < self._configuration.min_observations:
            return  # A flicker, not a face that was followed.
        self._closed.append(track)
        self._trim(MAX_TRACKS)

    def _trim(self, limit: int) -> None:
        """Keep memory and output bounded: the shortest, then the latest, tracks go first."""
        while self._closed and (
            len(self._closed) > limit
            or sum(len(track.observations) for track in self._closed) > MAX_OBSERVATIONS
        ):
            self._closed.remove(min(self._closed, key=lambda t: (len(t.observations), -t.number)))
            self._dropped += 1

    def finish(self, duration_us: int) -> FaceTracks:
        for track in self._open:
            self._close(track)
        self._open = []
        # Ids follow the order of first appearance, not the order in which tracks ended.
        kept = sorted(self._closed, key=lambda t: t.number)
        return FaceTracks(
            tuple(self._result(n, track, duration_us) for n, track in enumerate(kept, 1)),
            self._dropped,
        )

    def _result(self, number: int, track: _Track, duration_us: int) -> FaceTrack:
        observations = smoothed(track.observations, self._configuration.smoothing_us)
        # A sample stands for the time until the next one, but never past the end of the media.
        end = min(observations[-1].at_us + self._configuration.sample_interval_us, duration_us)
        return FaceTrack(f"face-{number}", observations[0].at_us, end, observations)


def smoothed(observations: list[FaceObservation], reach_us: int) -> tuple[FaceObservation, ...]:
    """Centred triangular mean of the edges over observations closer than `reach_us`.

    The whole video is known, so the mean looks both ways and adds no lag. Faces further away in
    time than the reach, such as those across a miss, have no weight.
    """
    if reach_us == 0:
        return tuple(observations)
    result = []
    first = 0
    for observation in observations:
        while observation.at_us - observations[first].at_us >= reach_us:
            first += 1
        weights = left = top = right = bottom = 0.0
        for other in observations[first:]:
            if other.at_us - observation.at_us >= reach_us:
                break
            weight = 1 - abs(other.at_us - observation.at_us) / reach_us
            weights += weight
            left += weight * other.box.left
            top += weight * other.box.top
            right += weight * other.box.right
            bottom += weight * other.box.bottom
        # Rounding must not push an edge out of the picture.
        box = FaceBox(
            max(0.0, left / weights),
            max(0.0, top / weights),
            min(1.0, right / weights),
            min(1.0, bottom / weights),
        )
        result.append(FaceObservation(observation.at_us, box, observation.confidence))
    return tuple(result)
