"""Orchestration independent of MediaPipe, video decoding, queue, storage and frameworks."""

from collections.abc import Callable, Iterable

from editagent_ai_worker.domain.analysis.faces import (
    FaceAnalysis,
    IFaceDetector,
    IFaceTracker,
    VideoFrame,
)


def analyse_faces(
    frames: Iterable[VideoFrame],
    detector: IFaceDetector,
    tracker: IFaceTracker,
    duration_us: int,
    progress: Callable[[int], None] | None = None,
) -> FaceAnalysis:
    sampled = 0
    for frame in frames:
        if frame.at_us >= duration_us:
            # The last proxy frame can lie past the exact end of the source. The iterator is still
            # read to its end, because its last step verifies what was decoded.
            continue
        tracker.update(frame.at_us, detector.detect(frame))
        sampled += 1
        if progress is not None:
            progress(frame.at_us)
    result = tracker.finish(duration_us)
    return FaceAnalysis(result.tracks, result.dropped_tracks, sampled)
