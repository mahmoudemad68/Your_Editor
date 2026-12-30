"""The pinned model on real footage, the proxy reader, setup and the job boundary.

The two people in the two-speaker clip stay on their own side of the picture, so the side is the
ground truth for who a box belongs to.
"""

from __future__ import annotations

import hashlib
import io
import json
import subprocess
import sys
import tarfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import av
import pytest

from editagent_ai_worker.composition import faces as composition
from editagent_ai_worker.composition.analysis_job import detect_faces
from editagent_ai_worker.contracts.media_analysis_generated import FacesCompleted
from editagent_ai_worker.domain.analysis.faces import (
    FaceBox,
    FaceError,
    FaceModelError,
    FaceTimeout,
    InvalidVideo,
    VideoFrame,
)
from editagent_ai_worker.domain.analysis.voice_activity import AudioIdentity
from editagent_ai_worker.infrastructure import face_model
from editagent_ai_worker.infrastructure import proxy_frames as proxy_reader
from editagent_ai_worker.infrastructure.analysis_failures import AnalysisInputError
from editagent_ai_worker.infrastructure.face_config import FaceSettings, load_face_settings
from editagent_ai_worker.infrastructure.faces_schema import _box
from editagent_ai_worker.infrastructure.mediapipe_faces import MediaPipeFaceDetector
from editagent_ai_worker.infrastructure.proxy_frames import ProxyIdentity, proxy_frames

FIXTURES = Path(__file__).resolve().parents[3] / "tests/fixtures/faces"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text())
STEP = 200_000


def nothing() -> None:
    return None


def identity(file: str) -> ProxyIdentity:
    with av.open(str(FIXTURES / file)) as container:
        video = container.streams.video[0].codec_context
        return ProxyIdentity(
            hashlib.sha256((FIXTURES / file).read_bytes()).hexdigest(), video.width, video.height
        )


def analyse(file: str, seconds: int, **settings: Any) -> dict[str, Any]:
    configured = FaceSettings(**settings)
    result = composition.analyse_proxy(
        lambda: (FIXTURES / file).open("rb"),
        identity(file),
        seconds * 1_000_000,
        configured,
        nothing,
    )
    assert result.sampled_frames == seconds * configured.samples_per_second
    section = composition.completed_section(result, configured, "a" * 64, "artifact", "b" * 64)
    FacesCompleted.model_validate(section)
    data: dict[str, Any] = section["data"]
    return data


def centre(observation: dict[str, Any]) -> tuple[float, float]:
    box = observation["boundingBox"]
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def continuity(
    tracks: list[dict[str, Any]], samples: int, person: Callable[[dict[str, Any]], str]
) -> dict[str, dict[str, float]]:
    """Per person: how often the id changes, how many extra tracks there are, and the coverage."""
    seen: dict[str, list[tuple[int, str]]] = {}
    for track in tracks:
        for observation in track["observations"]:
            seen.setdefault(person(observation), []).append((int(observation["atUs"]), track["id"]))
    report = {}
    for name, observations in seen.items():
        ids = [track for _, track in sorted(observations)]
        report[name] = {
            "switches": sum(a != b for a, b in zip(ids, ids[1:], strict=False)),
            "fragments": len(set(ids)) - 1,
            "coverage": len({at for at, _ in observations}) / samples,
        }
    return report


def test_fixture_bytes_are_the_recorded_ones() -> None:
    files = {entry["file"]: entry["sha256"] for entry in MANIFEST["fixtures"]}
    assert set(files) == {path.name for path in FIXTURES.glob("*.mp4")}
    for file, sha256 in files.items():
        assert hashlib.sha256((FIXTURES / file).read_bytes()).hexdigest() == sha256


@pytest.mark.parametrize("rate", [2, 5, 10])
def test_two_speakers_keep_two_stable_tracks(rate: int) -> None:
    tracks = analyse("two-speakers.mp4", 12, samples_per_second=rate)["tracks"]
    assert [track["id"] for track in tracks] == ["face-1", "face-2"]
    report = continuity(tracks, 12 * rate, lambda o: "left" if centre(o)[0] < 0.5 else "right")
    perfect = {"switches": 0, "fragments": 0, "coverage": 1.0}
    assert report == {"left": perfect, "right": perfect}


def test_one_speaker_is_one_track_and_repeated_runs_are_identical() -> None:
    first = analyse("one-speaker.mp4", 8)
    assert continuity(first["tracks"], 40, lambda _: "speaker") == {
        "speaker": {"switches": 0, "fragments": 0, "coverage": 1.0}
    }
    assert first["tracks"][0]["startUs"] == "0"
    assert first["tracks"][0]["endUs"] == "8000000"
    assert analyse("one-speaker.mp4", 8) == first


@pytest.mark.parametrize("file", ["phone-90.mp4", "phone-270.mp4"])
def test_boxes_of_rotated_phone_footage_are_in_the_upright_picture(file: str) -> None:
    """The same moment filmed landscape says where the face is, seen through the portrait window."""
    window = MANIFEST["portrait"]
    landscape = analyse("one-speaker.mp4", 8)["tracks"][0]["observations"]
    [track] = analyse(file, 4)["tracks"]
    assert len(track["observations"]) == 20
    for expected, found in zip(landscape, track["observations"], strict=False):
        assert expected["atUs"] == found["atUs"]
        x, y = centre(expected)
        assert centre(found)[0] == pytest.approx((x - window["x"]) / window["width"], abs=0.05)
        assert centre(found)[1] == pytest.approx((y - window["y"]) / window["height"], abs=0.03)
        width = expected["boundingBox"]["width"] / window["width"]
        assert found["boundingBox"]["width"] == pytest.approx(width, abs=0.06)


def test_a_sample_is_the_first_frame_at_or_after_its_time() -> None:
    def times(interval: int) -> list[int]:
        file = "phone-90.mp4"
        frames = proxy_frames(
            lambda: (FIXTURES / file).open("rb"), identity(file), interval, nothing
        )
        return [frame.at_us for frame in frames]

    assert times(STEP) == [n * STEP for n in range(20)]
    # Thirty frames per second have no frame at 1/7 s, and the grid must not drift.
    assert times(1_000_000 // 7)[:8] == [
        0,
        166_666,
        300_000,
        433_333,
        600_000,
        733_333,
        866_666,
        1_000_000,
    ]


def read(data: bytes, **change: Any) -> int:
    known = ProxyIdentity(hashlib.sha256(data).hexdigest(), 302, 540)
    known = ProxyIdentity(**{**vars(known), **change})
    return sum(1 for _ in proxy_frames(lambda: io.BytesIO(data), known, STEP, nothing))


def test_the_reader_accepts_only_the_verified_upright_proxy() -> None:
    good = (FIXTURES / "phone-90.mp4").read_bytes()
    assert read(good) == 20
    remuxed = io.BytesIO()
    with (
        av.open(io.BytesIO(good), "r") as source,
        av.open(remuxed, "w", format="matroska") as target,
    ):
        stream = target.add_stream_from_template(source.streams.video[0])
        for packet in source.demux(source.streams.video[0]):
            if packet.dts is not None:
                packet.stream = stream
                target.mux(packet)
    sideways = (FIXTURES / "phone-90-source.mp4").read_bytes()
    for refused in (
        lambda: read(good, sha256="0" * 64),
        lambda: read(good, width=304),
        lambda: read(good, width=0),
        lambda: read(good, width=4096, height=4096),
        lambda: read(b""),
        lambda: read(b"#EXTM3U\nfile:///etc/passwd\n"),
        lambda: read(b"\0" * 4096),
        lambda: read(good[: len(good) // 2]),
        lambda: read(remuxed.getvalue()),
        lambda: read(sideways, width=640, height=360),
    ):
        with pytest.raises(InvalidVideo):
            refused()  # type: ignore[no-untyped-call]


def test_the_decoder_never_sees_bytes_that_were_not_verified(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Two proxies of the same size; storage answers with either, or with the wrong one later."""
    good, other = ((FIXTURES / f"phone-{turn}.mp4").read_bytes() for turn in (90, 270))
    proxy = ProxyIdentity(hashlib.sha256(good).hexdigest(), 302, 540)
    fed: list[bytes] = []
    real = av.open

    def spy(source: Any, *args: Any, **options: Any) -> Any:
        fed.append(b"")

        class Recorded:
            def read(self, size: int = -1) -> bytes:
                block: bytes = source.read(size)
                fed[-1] += block
                return block

        # The decoder gets no seek and no name to open the file again.
        assert not hasattr(source, "seek") and not hasattr(source, "name")
        return real(Recorded(), *args, **options)

    monkeypatch.setattr(av, "open", spy)

    def frames(*answers: bytes) -> tuple[int, int]:
        fed.clear()
        left = list(answers)
        count = sum(
            1
            for _ in proxy_frames(
                lambda: io.BytesIO(left.pop(0)), proxy, STEP, nothing, scratch=tmp_path
            )
        )
        return count, len(left)

    # The second answer is never asked for.
    assert frames(good, other) == (20, 1)
    assert len(fed) == 1 and fed[0] and good.startswith(fed[0])
    for substituted in (other, good + b"\0", good[:-1], other[:1024] + good[1024:]):
        with pytest.raises(InvalidVideo, match="identity"):
            frames(substituted, good)
        assert fed == []
    assert list(tmp_path.iterdir()) == []


def test_the_staged_proxy_is_bounded_and_leaves_nothing_behind(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    data = (FIXTURES / "phone-90.mp4").read_bytes()
    proxy = ProxyIdentity(hashlib.sha256(data).hexdigest(), 302, 540)

    def frames() -> Any:
        return proxy_frames(lambda: io.BytesIO(data), proxy, STEP, nothing, scratch=tmp_path)

    running = frames()
    next(running)
    assert list(tmp_path.iterdir()) == []  # No other process can find the file by a name.
    running.close()
    monkeypatch.setattr(proxy_reader, "MAX_PROXY_BYTES", len(data))
    assert len(list(frames())) == 20
    monkeypatch.setattr(proxy_reader, "MAX_PROXY_BYTES", len(data) - 1)
    monkeypatch.setattr(av, "open", None)
    with pytest.raises(InvalidVideo, match="bound"):
        list(frames())


@pytest.mark.parametrize("calls_left", [1, 20])
def test_a_deadline_stops_staging_and_decoding_and_closes_the_stream(calls_left: int) -> None:
    data = (FIXTURES / "phone-90.mp4").read_bytes()
    proxy = ProxyIdentity(hashlib.sha256(data).hexdigest(), 302, 540)
    opened: list[io.BytesIO] = []
    calls = 0

    def open_stream() -> io.BytesIO:
        opened.append(io.BytesIO(data))
        return opened[-1]

    def check() -> None:
        nonlocal calls
        calls += 1
        if calls > calls_left:
            raise FaceTimeout("late")

    with pytest.raises(FaceTimeout):
        for _ in proxy_frames(open_stream, proxy, STEP, check):
            pass
    assert len(opened) == 1
    assert all(stream.closed for stream in opened)


def test_a_transport_error_while_staging_keeps_its_own_type() -> None:
    data = (FIXTURES / "phone-90.mp4").read_bytes()
    proxy = ProxyIdentity(hashlib.sha256(data).hexdigest(), 302, 540)

    class Dropped(io.BytesIO):
        def read(self, size: int | None = -1, /) -> bytes:
            if self.tell() > 0:
                raise ConnectionResetError("private host name")
            return super().read(size)

    with pytest.raises(ConnectionResetError):
        list(proxy_frames(lambda: Dropped(data), proxy, STEP, nothing))


def job(change: dict[str, Any] | None = None, **arguments: Any) -> tuple[Any, Any, list[int]]:
    file = FIXTURES / "one-speaker.mp4"
    sha256 = hashlib.sha256(file.read_bytes()).hexdigest()
    parameters = load_face_settings().model_dump(exclude={"model_path", "library_root"})
    progress: list[int] = []
    values = {
        "kind": "proxy",
        "metadata": {"variant": "proxy", "width": 640, "height": 360},
        "parameters": {"version": "us207-v1", **parameters, **(change or {})},
        "deadline_ms": int(time.time() * 1000) + 60_000,
        **arguments,
    }
    section, effective = detect_faces(
        lambda: file.open("rb"),
        values["kind"],
        values["metadata"],
        AudioIdentity("asset", "a" * 64, "artifact", sha256, 8_000_000, 0, 8_000_000),
        values["parameters"],
        deadline_ms=values["deadline_ms"],
        progress=progress.append,
    )
    return section, effective, progress


def test_the_job_returns_a_canonical_section_with_full_provenance() -> None:
    section, effective, progress = job({"samples_per_second": 2, "min_observations": 2})
    FacesCompleted.model_validate(section)
    provenance = section["provenance"]
    assert provenance["analyzer"] == "mediapipe-face-detector"
    assert provenance["runtimeVersion"] == "0.10.33"
    assert provenance["model"]["sha256"] == face_model.MODEL_SHA256
    assert provenance["sourceSha256"] == "a" * 64
    assert effective["samples_per_second"] == 2
    assert (effective["sampledFrames"], effective["droppedTracks"]) == (16, 0)
    assert not any("path" in key or "root" in key for key in effective)
    assert progress == sorted(progress) and 0 < len(progress) <= 20 and progress[-1] < 100


def test_the_job_refuses_wrong_inputs_settings_and_time() -> None:
    refused: list[tuple[type[Exception], dict[str, Any]]] = [
        (AnalysisInputError, {"kind": "extracted-audio"}),
        (AnalysisInputError, {"metadata": {"variant": "proxy"}}),
        (AnalysisInputError, {"parameters": None}),
        (InvalidVideo, {"metadata": {"width": 360, "height": 640}}),
        (FaceTimeout, {"deadline_ms": 1}),
    ]
    for error, arguments in refused:
        with pytest.raises(error):
            job(**arguments)
    with pytest.raises(FaceModelError):
        job({"version": "us207-v0"})
    with pytest.raises(ValueError):
        job({"start_confidence": 0.2})
    with pytest.raises(ValueError):
        job({"unknown": 1})


def test_settings_come_from_the_environment_and_fail_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("EDITAGENT_FACES_SAMPLES_PER_SECOND", "10")
    assert load_face_settings().tracking().sample_interval_us == 100_000
    for name, value in [
        ("SAMPLES_PER_SECOND", "11"),
        ("DEVICE", "cuda"),
        ("START_CONFIDENCE", "0.1"),
        ("MAX_GAP_US", "1000"),
        ("TIMEOUT_MS", "0"),
    ]:
        with monkeypatch.context() as scoped:
            scoped.setenv(f"EDITAGENT_FACES_{name}", value)
            with pytest.raises(FaceModelError):
                load_face_settings()


def test_every_rounded_box_stays_inside_the_picture() -> None:
    for left in range(0, 10_000):
        box = _box(FaceBox(left / 10_000 + 0.00004, 0.99999, 1.0, 1.0))
        assert box["x"] + box["width"] <= 1 and box["y"] + box["height"] <= 1
        assert box["width"] > 0 and box["height"] > 0


def test_the_adapter_leaves_no_stand_in_modules_behind() -> None:
    settings = load_face_settings()
    with composition.build_face_detector(settings) as detector:
        assert detector.detect(VideoFrame(0, 32, 32, bytes(32 * 32 * 3))) == ()
    for name in ("cv2", "matplotlib", "matplotlib.pyplot"):
        assert name not in sys.modules


def test_a_changed_model_or_library_is_never_loaded(tmp_path: Path) -> None:
    settings = load_face_settings()
    broken = tmp_path / "model.tflite"
    data = bytearray(settings.model_path.read_bytes())
    data[100] ^= 1
    broken.write_bytes(data)
    with pytest.raises(FaceModelError, match="integrity"):
        MediaPipeFaceDetector(broken, settings.library_root, 0.3)
    link = tmp_path / "link.tflite"
    link.symlink_to(settings.model_path)
    for path in (link, tmp_path / "missing"):
        with pytest.raises(FaceModelError):
            MediaPipeFaceDetector(path, settings.library_root, 0.3)
    with pytest.raises(FaceModelError):
        MediaPipeFaceDetector(settings.model_path, tmp_path, 0.3)
    with pytest.raises(FaceModelError):
        face_model.verify_face_assets(settings.model_path, tmp_path)


def debian_package(files: dict[str, bytes]) -> bytes:
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:xz") as tar:
        for name, content in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            tar.addfile(info, io.BytesIO(content))
    package = b"!<arch>\n"
    for member, body in ((b"debian-binary", b"2.0\n"), (b"data.tar.xz", archive.getvalue())):
        package += member.ljust(48) + str(len(body)).encode().ljust(10) + b"`\n" + body
        package += b"\n" * (len(body) % 2)
    return package


def test_setup_publishes_only_the_pinned_bytes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    content, model = b"library bytes", b"model bytes"
    package = debian_package({"./usr/lib/x86_64-linux-gnu/lib.so.1.0": content})

    def sha(data: bytes) -> str:
        return hashlib.sha256(data).hexdigest()

    pinned = face_model.PinnedLibrary(
        "libx", len(package), sha(package), "lib.so.1.0", "lib.so.1", len(content), sha(content)
    )
    monkeypatch.setattr(face_model, "GL_LIBRARIES", (pinned,))
    monkeypatch.setattr(face_model, "MODEL_SIZE", len(model))
    monkeypatch.setattr(face_model, "MODEL_SHA256", sha(model))
    served = {face_model.MODEL_URL: model, pinned.url: package}
    requests: list[str] = []

    def urlopen(url: str, timeout: int) -> io.BytesIO:
        requests.append(url)
        return io.BytesIO(served[url])

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    target, root = tmp_path / "share/model.tflite", tmp_path / "share/gl"
    face_model.acquire_face_assets(target, root)
    face_model.acquire_face_assets(target, root)  # A second run only verifies.
    assert len(requests) == 2
    assert (root / "lib.so.1").read_bytes() == content
    assert target.read_bytes() == model
    assert sorted(path.name for path in target.parent.iterdir()) == ["gl", "model.tflite"]

    (root / "lib.so.1").write_bytes(b"X" + content[1:])
    with pytest.raises(FaceModelError):
        face_model.acquire_face_assets(target, root)
    served[pinned.url] = package[:-1] + b"X"
    served[face_model.MODEL_URL] = b"X" + model[1:]
    for acquire in (
        lambda: face_model.acquire_model(tmp_path / "other/model"),
        lambda: face_model.acquire_library(pinned, tmp_path / "other"),
    ):
        with pytest.raises(FaceModelError):
            acquire()  # type: ignore[no-untyped-call]
    assert list((tmp_path / "other").iterdir()) == []


def test_a_malformed_package_is_refused() -> None:
    package = debian_package({"./other": b"x"})
    with pytest.raises((FaceModelError, KeyError)):
        face_model.package_member(package, "./missing")
    for data in (b"", b"PK\3\4", b"!<arch>\n", b"!<arch>\n" + b"x" * 60):
        with pytest.raises(FaceModelError):
            face_model.package_member(data, "./missing")


def test_the_local_command_proves_the_runtime_and_reports_safely(tmp_path: Path) -> None:
    def run(*arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-m", "editagent_ai_worker.composition.faces", *arguments],
            capture_output=True,
            text=True,
            timeout=60,
        )

    ready = run("--check")
    assert ready.returncode == 0 and "Face detector ready" in ready.stdout
    report = run("--proxy", str(FIXTURES / "phone-90.mp4"))
    assert len(json.loads(report.stdout)["faces"]["tracks"]) == 1
    broken = tmp_path / "private-name.mp4"
    broken.write_bytes(b"not a video")
    refused = run("--proxy", str(broken))
    assert refused.returncode == 1 and "private-name" not in refused.stdout
    assert run().returncode == 2


def test_the_detector_reports_native_failures_without_details(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with composition.build_face_detector(load_face_settings()) as detector:

        class Broken:
            def detect(self, _image: object) -> None:
                raise RuntimeError("private native detail")

            def close(self) -> None:
                return None

        original = detector._detector
        monkeypatch.setattr(detector, "_detector", Broken())
        with pytest.raises(FaceError) as caught:
            detector.detect(VideoFrame(0, 1, 1, b"\0\0\0"))
        assert "private" not in str(caught.value)
        original.close()
