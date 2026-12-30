"""Tracking rules on synthetic boxes: no model, video or framework."""

from __future__ import annotations

import random

import pytest

from editagent_ai_worker.application.faces import analyse_faces
from editagent_ai_worker.domain.analysis import face_tracking
from editagent_ai_worker.domain.analysis.face_tracking import (
    IouFaceTracker,
    intersection_over_union,
    overlap_of_smaller,
    smoothed,
)
from editagent_ai_worker.domain.analysis.faces import (
    FaceBox,
    FaceDetection,
    FaceObservation,
    FaceTrack,
    FaceTrackingConfiguration,
    FaceTracks,
    VideoFrame,
    clipped_box,
)

STEP = 200_000
SETTINGS = FaceTrackingConfiguration(
    sample_interval_us=STEP,
    start_confidence=0.5,
    min_iou=0.2,
    max_gap_us=1_000_000,
    min_observations=3,
    smoothing_us=0,
)


def face(x: float, y: float = 0.3, size: float = 0.1, confidence: float = 0.9) -> FaceDetection:
    return FaceDetection(FaceBox(x, y, x + size, y + size), confidence)


def track(
    samples: list[list[FaceDetection]], settings: FaceTrackingConfiguration = SETTINGS
) -> FaceTracks:
    tracker = IouFaceTracker(settings)
    for index, detections in enumerate(samples):
        tracker.update(index * STEP, tuple(detections))
    return tracker.finish(len(samples) * STEP)


def lefts(result: FaceTracks) -> list[list[float]]:
    return [[round(o.box.left, 3) for o in t.observations] for t in result.tracks]


def test_two_faces_keep_their_ids_whatever_order_the_detector_reports() -> None:
    chooser = random.Random(7)
    samples = [[face(0.2 + n * 0.005), face(0.7 - n * 0.005)] for n in range(40)]
    expected = track(samples)
    for sample in samples[1:]:
        chooser.shuffle(sample)
    result = track(samples)
    assert result == expected
    assert [t.track_id for t in result.tracks] == ["face-1", "face-2"]
    assert [len(t.observations) for t in result.tracks] == [40, 40]
    assert result.tracks[0].observations[-1].box.left == pytest.approx(0.395)


def test_prediction_follows_a_face_that_outruns_its_own_box() -> None:
    # 0.09 per sample with a 0.1 box: neighbouring boxes overlap by only 0.05 of their union.
    moving = [0.05, 0.08, 0.14, 0.23, 0.32, 0.41, 0.50]
    assert intersection_over_union(face(0.32).box, face(0.41).box) < SETTINGS.min_iou
    assert len(track([[face(x)] for x in moving]).tracks) == 1


def test_a_miss_within_the_gap_keeps_the_id_and_a_longer_one_does_not() -> None:
    present, missed = [face(0.4)], list[FaceDetection]()
    within = track([present] * 4 + [missed] * 4 + [present] * 4)
    assert [len(t.observations) for t in within.tracks] == [8]
    # No box is invented for the samples in between.
    assert [o.at_us // STEP for o in within.tracks[0].observations] == [0, 1, 2, 3, 8, 9, 10, 11]
    beyond = track([present] * 4 + [missed] * 5 + [present] * 4)
    assert [t.track_id for t in beyond.tracks] == ["face-1", "face-2"]
    assert beyond.tracks[0].end_us == 4 * STEP


def test_weak_detections_continue_a_live_track_but_never_start_or_revive_one() -> None:
    weak = [face(0.4, confidence=0.35)]
    assert track([weak] * 10).tracks == ()
    turned = track([[face(0.4)]] * 3 + [weak] * 5 + [[face(0.4)]] * 3)
    assert [len(t.observations) for t in turned.tracks] == [11]
    after_miss = track([[face(0.4)]] * 3 + [[]] + [weak] * 2)
    assert [len(t.observations) for t in after_miss.tracks] == [3]


def test_a_second_box_on_a_followed_face_does_not_split_it() -> None:
    # Boxes of a turning head as the model reported them, 4.2 s to 5.4 s into a NASA interview.
    height = 16 / 9
    reported = [
        [(0.607, 0.357, 0.053, 0.59)],
        [(0.615, 0.370, 0.045, 0.61), (0.597, 0.343, 0.055, 0.56)],
        [(0.601, 0.341, 0.055, 0.63), (0.621, 0.380, 0.041, 0.56)],
        [(0.608, 0.343, 0.048, 0.57), (0.622, 0.380, 0.040, 0.40)],
        [(0.614, 0.337, 0.048, 0.63)],
        [(0.618, 0.356, 0.044, 0.67)],
        [(0.610, 0.341, 0.059, 0.77)],
    ]
    samples = [
        [FaceDetection(FaceBox(x, y, x + w, y + w * height), c) for x, y, w, c in sample]
        for sample in reported
    ]
    result = track(samples)
    assert [len(t.observations) for t in result.tracks] == [7]
    # Two people side by side are not duplicates of each other.
    assert overlap_of_smaller(face(0.4).box, face(0.48).box) < face_tracking.DUPLICATE_OVERLAP
    assert len(track([[face(0.4), face(0.48)]] * 5).tracks) == 2


def test_flickers_are_left_out_and_ids_follow_first_appearance() -> None:
    samples = [[face(0.1)]] + [[face(0.7), face(0.4)]] * 2 + [[face(0.7), face(0.4)]] * 8
    result = track(samples)
    assert [t.track_id for t in result.tracks] == ["face-1", "face-2"]
    assert lefts(result)[0][0] == 0.7
    assert result.dropped_tracks == 0


def test_output_stays_inside_the_bounds_and_counts_what_it_drops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    samples = [[face(0.1), face(0.4), face(0.7)]] * 3 + [[face(0.4), face(0.7)]] * 2
    samples += [[face(0.7)]] * 2
    monkeypatch.setattr(face_tracking, "MAX_TRACKS", 2)
    result = track(samples)
    assert [len(t.observations) for t in result.tracks] == [5, 7]
    assert result.dropped_tracks == 1
    monkeypatch.setattr(face_tracking, "MAX_OBSERVATIONS", 7)
    result = track(samples)
    assert [len(t.observations) for t in result.tracks] == [7]
    assert result.dropped_tracks == 2


def test_smoothing_is_centred_and_does_not_reach_across_a_miss() -> None:
    def at(index: int, x: float) -> FaceObservation:
        return FaceObservation(index * STEP, face(x).box, 0.9)

    jitter = [at(0, 0.40), at(1, 0.43), at(2, 0.40), at(3, 0.43), at(4, 0.40)]
    result = smoothed(jitter, 300_000)
    inner = [o.box.left for o in result[1:4]]
    assert max(inner) - min(inner) < 0.01
    # A steady movement is unchanged: the mean looks equally far both ways.
    steady = smoothed([at(n, 0.2 + n * 0.01) for n in range(6)], 300_000)
    assert [o.box.left for o in steady[1:5]] == pytest.approx([0.21, 0.22, 0.23, 0.24])
    apart = [at(0, 0.2), at(5, 0.6)]
    assert [o.box.left for o in smoothed(apart, 300_000)] == pytest.approx([0.2, 0.6])
    assert smoothed(jitter, 0) == tuple(jitter)


def test_boxes_are_clipped_to_the_picture() -> None:
    assert clipped_box(-0.1, 0.9, 0.2, 1.3) == FaceBox(0.0, 0.9, 0.2, 1.0)
    assert clipped_box(1.1, 0.2, 1.4, 0.4) is None
    assert clipped_box(float("nan"), 0.2, 0.4, 0.4) is None
    edge = [[face(0.9 - n * 0.0001, size=0.1)] for n in range(5)]
    for observation in track(edge).tracks[0].observations:
        assert observation.box.right <= 1


def test_the_end_of_a_track_never_passes_the_end_of_the_media() -> None:
    tracker = IouFaceTracker(SETTINGS)
    for index in range(4):
        tracker.update(index * STEP, (face(0.4),))
    assert tracker.finish(650_000).tracks[0].end_us == 650_000


@pytest.mark.parametrize(
    "change",
    [
        {"sample_interval_us": 99_999},
        {"max_gap_us": STEP - 1},
        {"min_iou": 0.0},
        {"start_confidence": 1.1},
        {"min_observations": 0},
        {"smoothing_us": -1},
    ],
)
def test_unsafe_tracking_settings_are_refused(change: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        FaceTrackingConfiguration(**{**vars(SETTINGS), **change})


def test_invalid_domain_values_are_refused() -> None:
    with pytest.raises(ValueError):
        FaceBox(0.5, 0.1, 0.5, 0.2)
    with pytest.raises(ValueError):
        FaceBox(0.1, 0.1, 1.1, 0.2)
    with pytest.raises(ValueError):
        VideoFrame(0, 2, 2, b"\0" * 11)
    observation = FaceObservation(5, face(0.1).box, 0.5)
    for observations, end in [((), 10), ((observation, observation), 10), ((observation,), 5)]:
        with pytest.raises(ValueError):
            FaceTrack("face-1", 0, end, observations)
    tracker = IouFaceTracker(SETTINGS)
    tracker.update(10, ())
    with pytest.raises(ValueError):
        tracker.update(10, ())


def test_the_use_case_needs_only_ports_and_reads_the_frames_to_their_end() -> None:
    class Detector:
        def detect(self, frame: VideoFrame) -> tuple[FaceDetection, ...]:
            return (face(0.4),)

    finished = False

    def frames() -> object:
        nonlocal finished
        for index in range(6):
            yield VideoFrame(index * STEP, 1, 1, b"\0\0\0")
        finished = True

    seen: list[int] = []
    result = analyse_faces(
        frames(),  # type: ignore[arg-type]
        Detector(),
        IouFaceTracker(SETTINGS),
        900_000,
        seen.append,
    )
    assert finished  # The last step of the real iterator verifies the decoded bytes.
    assert result.sampled_frames == 5  # The frame at 1.0 s lies past the end of the source.
    assert seen == [0, STEP, 2 * STEP, 3 * STEP, 4 * STEP]
    assert result.tracks[0].end_us == 900_000
