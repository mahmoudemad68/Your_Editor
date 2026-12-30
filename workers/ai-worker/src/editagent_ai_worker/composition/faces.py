"""Face analysis of one verified proxy: used by the queue job and by a trusted local command."""

from __future__ import annotations

import argparse
import hashlib
import json
import resource
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import av

from editagent_ai_worker.application.faces import analyse_faces
from editagent_ai_worker.domain.analysis.face_tracking import IouFaceTracker
from editagent_ai_worker.domain.analysis.faces import (
    FaceAnalysis,
    FaceError,
    FaceTimeout,
    VideoFrame,
)
from editagent_ai_worker.infrastructure.face_config import FaceSettings, load_face_settings
from editagent_ai_worker.infrastructure.face_model import MODEL_NAME, MODEL_SHA256, MODEL_VERSION
from editagent_ai_worker.infrastructure.faces_schema import to_document
from editagent_ai_worker.infrastructure.mediapipe_faces import (
    ANALYZER_NAME,
    RUNTIME,
    MediaPipeFaceDetector,
    runtime_version,
)
from editagent_ai_worker.infrastructure.proxy_frames import (
    ByteStream,
    ProxyIdentity,
    proxy_frames,
)

# Covers the sampling, tracking and smoothing rules as well as the model.
ANALYZER_VERSION = "us207-v1"


def build_face_detector(settings: FaceSettings) -> MediaPipeFaceDetector:
    return MediaPipeFaceDetector(
        settings.model_path, settings.library_root, settings.detection_confidence, settings.device
    )


def deadline_check(settings: FaceSettings) -> Callable[[], None]:
    deadline = time.monotonic() + settings.timeout_ms / 1000

    def check() -> None:
        if time.monotonic() >= deadline:
            raise FaceTimeout("Face analysis timed out")

    return check


def analyse_proxy(
    open_stream: Callable[[], ByteStream],
    proxy: ProxyIdentity,
    duration_us: int,
    settings: FaceSettings,
    check: Callable[[], None],
    progress: Callable[[int], None] | None = None,
    scratch: Path | None = None,
) -> FaceAnalysis:
    tracking = settings.tracking()
    with build_face_detector(settings) as detector:
        return analyse_faces(
            proxy_frames(open_stream, proxy, tracking.sample_interval_us, check, scratch),
            detector,
            IouFaceTracker(tracking),
            duration_us,
            progress,
        )


def effective_parameters(settings: FaceSettings, result: FaceAnalysis) -> dict[str, Any]:
    """What the receipt records beside the result, without deployment paths."""
    return {
        **settings.model_dump(mode="json", exclude={"library_root", "model_path"}),
        "sampledFrames": result.sampled_frames,
        "droppedTracks": result.dropped_tracks,
    }


def completed_section(
    result: FaceAnalysis,
    settings: FaceSettings,
    source_sha256: str,
    artifact_id: str,
    proxy_sha256: str,
) -> dict[str, Any]:
    configuration = settings.model_dump(mode="json", exclude={"library_root", "model_path"})
    return {
        "status": "completed",
        "data": to_document(result),
        "provenance": {
            "analyzer": ANALYZER_NAME,
            "analyzerVersion": ANALYZER_VERSION,
            "sourceSha256": source_sha256,
            "inputArtifactId": artifact_id,
            "inputSha256": proxy_sha256,
            "runtime": RUNTIME,
            "runtimeVersion": runtime_version(),
            "configurationSha256": hashlib.sha256(
                json.dumps(configuration, sort_keys=True).encode()
            ).hexdigest(),
            "model": {"name": MODEL_NAME, "version": MODEL_VERSION, "sha256": MODEL_SHA256},
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Detect and track faces in a local proxy file")
    parser.add_argument("--proxy", type=Path)
    parser.add_argument("--check", action="store_true", help="only prove that the runtime works")
    args = parser.parse_args()
    if args.check == (args.proxy is not None):
        parser.error("give either --proxy or --check")
    try:
        settings = load_face_settings()
        if args.check:
            with build_face_detector(settings) as detector:
                detector.detect(VideoFrame(0, 64, 64, bytes(64 * 64 * 3)))
            print(f"Face detector ready: {MODEL_NAME} {RUNTIME} {runtime_version()}")
            return 0
        path: Path = args.proxy
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        with av.open(str(path)) as container:
            video = container.streams.video[0].codec_context
            proxy = ProxyIdentity(digest, video.width, video.height)
            duration_us = container.duration or 0
        started = time.monotonic()
        result = analyse_proxy(
            lambda: path.open("rb"), proxy, duration_us, settings, deadline_check(settings)
        )
        print(
            json.dumps(
                {
                    "faces": to_document(result),
                    "parameters": effective_parameters(settings, result),
                    "processingWallTimeMs": round((time.monotonic() - started) * 1000, 3),
                    "peakRssBytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024,
                },
                sort_keys=True,
                separators=(",", ":"),
            )
        )
        return 0
    except (FaceError, OSError, ValueError, IndexError) as error:
        print(json.dumps({"error": type(error).__name__}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
