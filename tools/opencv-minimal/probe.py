"""Record facts about the installed wheel as JSON. qualify.py judges them.

Runs with the interpreter of the clean runtime environment and nothing else.
"""

from __future__ import annotations

import importlib.metadata
import json
import os
import platform
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np
import scenedetect
from scenedetect import AdaptiveDetector, ContentDetector, FrameTimecode

FPS = 30.0
SCENE_LENGTH = 40
WIDTH, HEIGHT = 320, 180
COLOURS = ((40, 60, 200), (190, 120, 30), (30, 180, 60), (210, 210, 200))
COMPILERS = ("gcc", "g++", "cc", "c++", "clang", "cpp", "ld", "as", "cmake", "ninja", "make")
IMAGE_TYPES = (
    "bmp",
    "png",
    "jpg",
    "webp",
    "tiff",
    "jp2",
    "avif",
    "gif",
    "hdr",
    "ppm",
    "exr",
    "ras",
)


def frames() -> list[np.ndarray]:
    """Four textured scenes with a slow pan: hard cuts at frames 40, 80 and 120."""
    result = []
    for seed, colour in enumerate(COLOURS):
        random = np.random.default_rng(seed)
        scene = np.full((HEIGHT, WIDTH + SCENE_LENGTH, 3), colour, np.uint8)
        for _ in range(20):
            x, y = int(random.integers(0, WIDTH)), int(random.integers(0, HEIGHT - 20))
            w, h = int(random.integers(10, 60)), int(random.integers(10, 40))
            scene[y : y + h, x : x + w] = random.integers(0, 256, 3)
        result += [scene[:, i // 2 : i // 2 + WIDTH].copy() for i in range(SCENE_LENGTH)]
    return result


def cuts(detector, images: list[np.ndarray]) -> list[int]:
    found = []
    for number, image in enumerate(images):
        found += detector.process_frame(FrameTimecode(number, FPS), image)
    found += detector.post_process(FrameTimecode(len(images) - 1, FPS)) or []
    return [cut.frame_num for cut in found]


def can_encode(extension: str) -> bool:
    try:
        return bool(cv2.imencode(f".{extension}", np.zeros((8, 8, 3), np.uint8))[0])
    except cv2.error:
        return False


def loaded_libraries() -> list[str]:
    """Shared objects mapped into this process, outside Python packages."""
    paths = {line.split(maxsplit=5)[-1].strip() for line in open("/proc/self/maps")}
    names = {
        Path(path).name
        for path in paths
        if ".so" in Path(path).name and "/python3" not in path and ".libs/" not in path
    }
    return sorted(names)


def main() -> None:
    images = frames()
    registry = cv2.videoio_registry
    facts = {
        "python": platform.python_version(),
        "glibc": platform.libc_ver()[1],
        "cv2": cv2.__version__,
        "cv2File": Path(cv2.__file__).relative_to(sys.prefix).as_posix(),
        "scenedetect": scenedetect.__version__,
        "buildInformation": cv2.getBuildInformation(),
        "videoBackends": sorted(registry.getBackendName(b) for b in registry.getBackends()),
        "encoders": [name for name in IMAGE_TYPES if can_encode(name)],
        "expectedCuts": [SCENE_LENGTH * i for i in range(1, len(COLOURS))],
        "contentDetectorCuts": cuts(ContentDetector(), images),
        "adaptiveDetectorCuts": cuts(AdaptiveDetector(), images),
        "distributions": sorted(
            f"{d.metadata['Name'].lower()}=={d.version}" for d in importlib.metadata.distributions()
        ),
        "loadedLibraries": loaded_libraries(),
        "compilersOnPath": [name for name in COMPILERS if shutil.which(name)],
        "path": os.environ.get("PATH", ""),
    }
    json.dump(facts, sys.stdout, indent=2, sort_keys=True)
    print()


if __name__ == "__main__":
    main()
