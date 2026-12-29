"""MediaPipe BlazeFace adapter. The only module that imports MediaPipe."""

from __future__ import annotations

import contextlib
import importlib.metadata
import sys
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType, TracebackType
from typing import Any, Literal

import numpy as np

from editagent_ai_worker.domain.analysis.faces import (
    FaceDetection,
    FaceModelError,
    VideoFrame,
    clipped_box,
)
from editagent_ai_worker.infrastructure.face_model import load_gl_libraries, verified_model

ANALYZER_NAME = "mediapipe-face-detector"
RUNTIME = "mediapipe"
# Far above the ten or so faces the model finds; bounds tracking work on hostile pictures.
MAX_FACES_PER_FRAME = 32
_DRAWING_MODULES = ("cv2", "matplotlib", "matplotlib.pyplot")


def runtime_version() -> str:
    return importlib.metadata.version("mediapipe")


@contextlib.contextmanager
def _without_drawing_packages() -> Iterator[None]:
    """MediaPipe imports OpenCV and Matplotlib for its drawing helpers, which are never called.

    Neither is installed (pyproject.toml, `exclude-dependencies`). Empty stand-ins exist only while
    MediaPipe is imported, so no other code can mistake them for the real packages.
    """
    added = {name: ModuleType(name) for name in _DRAWING_MODULES if name not in sys.modules}
    if "matplotlib" in added and "matplotlib.pyplot" in added:
        added["matplotlib"].__dict__["pyplot"] = added["matplotlib.pyplot"]
    sys.modules.update(added)
    try:
        yield
    finally:
        for name in added:
            sys.modules.pop(name, None)


class MediaPipeFaceDetector:
    """One detector per video and thread. Use it as a context manager to free native memory."""

    def __init__(
        self,
        model_path: Path,
        library_root: Path,
        detection_confidence: float,
        device: Literal["cpu", "gpu"] = "cpu",
    ) -> None:
        model = verified_model(model_path)
        load_gl_libraries(library_root)
        try:
            with _without_drawing_packages():
                import mediapipe as mp  # type: ignore[import-untyped]
                from mediapipe.tasks.python.core.base_options import (  # type: ignore[import-untyped]
                    BaseOptions,
                )
                from mediapipe.tasks.python.vision.face_detector import (  # type: ignore[import-untyped]
                    FaceDetector,
                    FaceDetectorOptions,
                )
            delegates = BaseOptions.Delegate
            self._image: Any = mp.Image
            self._format: Any = mp.ImageFormat.SRGB
            self._detector: Any = FaceDetector.create_from_options(
                FaceDetectorOptions(
                    base_options=BaseOptions(
                        model_asset_buffer=model,
                        delegate=delegates.GPU if device == "gpu" else delegates.CPU,
                    ),
                    min_detection_confidence=detection_confidence,
                )
            )
        except Exception as exc:
            raise FaceModelError("Face detector could not be initialized") from exc

    def __enter__(self) -> MediaPipeFaceDetector:
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        self._detector.close()

    def detect(self, frame: VideoFrame) -> tuple[FaceDetection, ...]:
        pixels = np.frombuffer(frame.rgb, np.uint8).reshape(frame.height, frame.width, 3)
        try:
            result = self._detector.detect(self._image(image_format=self._format, data=pixels))
            found = []
            for item in result.detections:
                box = item.bounding_box
                clipped = clipped_box(
                    box.origin_x / frame.width,
                    box.origin_y / frame.height,
                    (box.origin_x + box.width) / frame.width,
                    (box.origin_y + box.height) / frame.height,
                )
                if clipped is not None:
                    found.append(
                        FaceDetection(clipped, min(1.0, max(0.0, float(item.categories[0].score))))
                    )
        except Exception as exc:
            raise FaceModelError("Face detection failed") from exc
        # A fixed order makes tracking independent of the order the graph emits.
        found.sort(key=lambda d: (-d.confidence, d.box.left, d.box.top, d.box.right, d.box.bottom))
        return tuple(found[:MAX_FACES_PER_FRAME])
