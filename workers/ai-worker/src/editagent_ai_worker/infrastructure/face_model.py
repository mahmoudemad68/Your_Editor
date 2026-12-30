"""Explicit setup only: acquire the pinned BlazeFace model and the OpenGL loader it links to.

libmediapipe.so is linked to libEGL and libGLESv2 even when it runs on the CPU. A slim image has
neither, and Debian's packages pull in Mesa and LLVM. Setup therefore takes only the libglvnd
dispatch libraries (MIT) from three pinned Debian packages. Nothing is installed in the system and
no package script runs. Inference never downloads anything.
"""

from __future__ import annotations

import ctypes
import hashlib
import io
import os
import sys
import tarfile
import tempfile
from dataclasses import dataclass
from pathlib import Path

from editagent_ai_worker.domain.analysis.faces import FaceModelError
from editagent_ai_worker.infrastructure.pinned_download import download

MODEL_NAME = "blaze_face_full_range"
MODEL_VERSION = "float16-1"
MODEL_SHA256 = "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b"
MODEL_SIZE = 1_083_786
MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/face_detector/"
    "blaze_face_full_range/float16/1/blaze_face_full_range.tflite"
)

GLVND_VERSION = "1.7.0-1+b2"
_GLVND_POOL = "https://snapshot.debian.org/archive/debian/20251201T000000Z/pool/main/libg/libglvnd"
_LIBRARY_DIRECTORY = "./usr/lib/x86_64-linux-gnu/"


@dataclass(frozen=True)
class PinnedLibrary:
    package: str
    package_size: int
    package_sha256: str
    member: str
    soname: str
    size: int
    sha256: str

    @property
    def url(self) -> str:
        version = GLVND_VERSION.replace("+", "%2B")
        return f"{_GLVND_POOL}/{self.package}_{version}_amd64.deb"


# In load order: the other two need libGLdispatch.
GL_LIBRARIES = (
    PinnedLibrary(
        "libglvnd0",
        51_960,
        "887f74008166549ce9e100c906aa937e95d6e5ce1c8d86efe8c95fd953359b9c",
        "libGLdispatch.so.0.0.0",
        "libGLdispatch.so.0",
        723_248,
        "890baeef03fd73560a2fde85ebe9fb49ca3e90686923c5ee22101b28ec8ee7aa",
    ),
    PinnedLibrary(
        "libegl1",
        34_588,
        "62e7bc8ccd47a60e55aad17f83d8d474310d782eb8589bbce2ab714c31712406",
        "libEGL.so.1.1.0",
        "libEGL.so.1",
        88_544,
        "f4b60a4618fbf760f395f64dfd53320446ba1011151a80e411742b3232b194e6",
    ),
    PinnedLibrary(
        "libgles2",
        17_256,
        "e12c18aa77939d122ee1dea520ba0440b97dc19200b7396e03dff03a3ece74c1",
        "libGLESv2.so.2.1.0",
        "libGLESv2.so.2",
        71_832,
        "a705c66de30ca4e883120c70acae0f1011d7c3f97605eef331e03493beae3812",
    ),
)


def default_model_path() -> Path:
    return Path(sys.prefix) / "share" / "editagent" / "blaze_face_full_range.tflite"


def default_library_root() -> Path:
    return Path(sys.prefix) / "share" / "editagent" / "glvnd"


def _verify(path: Path, size: int, sha256: str) -> bytes:
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise FaceModelError("Pinned face detection asset is unavailable; run faces:setup")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise FaceModelError("Face detection asset integrity check failed")
    return data


def verified_model(path: Path) -> bytes:
    """The checked bytes themselves, so what is loaded is what was verified."""
    return _verify(path, MODEL_SIZE, MODEL_SHA256)


def verify_face_assets(model: Path, libraries: Path) -> None:
    verified_model(model)
    for library in GL_LIBRARIES:
        _verify(libraries / library.soname, library.size, library.sha256)


def load_gl_libraries(root: Path) -> None:
    """Satisfy MediaPipe's link dependency by soname, without a search path or system package."""
    try:
        for library in GL_LIBRARIES:
            _verify(root / library.soname, library.size, library.sha256)
            ctypes.CDLL(str(root / library.soname), mode=ctypes.RTLD_GLOBAL)
    except OSError as error:
        raise FaceModelError("Face detection runtime could not be loaded") from error


def package_member(package: bytes, name: str) -> bytes:
    """One file of a Debian package: an `ar` archive whose data.tar.xz holds the files."""
    if not package.startswith(b"!<arch>\n"):
        raise FaceModelError("Unsupported libglvnd package")
    offset = 8
    while offset + 60 <= len(package):
        header = package[offset : offset + 60]
        try:
            size = int(header[48:58])
        except ValueError as error:
            raise FaceModelError("Unsupported libglvnd package") from error
        body = package[offset + 60 : offset + 60 + size]
        if header[:16].rstrip(b" /") == b"data.tar.xz":
            with tarfile.open(fileobj=io.BytesIO(body), mode="r:xz") as archive:
                member = archive.extractfile(name)
                if member is not None:
                    return member.read()
        offset += 60 + size + size % 2
    raise FaceModelError("Unsupported libglvnd package")


def _publish(temporary: Path, path: Path, size: int, sha256: str) -> None:
    _verify(temporary, size, sha256)
    temporary.chmod(0o644)
    # Exclusive destination creation: concurrent setup cannot overwrite unknown bytes.
    try:
        os.link(temporary, path)
    except FileExistsError:
        _verify(path, size, sha256)


def _download(url: str, directory: Path, label: str, size: int) -> Path:
    fd, name = tempfile.mkstemp(prefix=".faces-download-", dir=directory)
    os.close(fd)
    temporary = Path(name)
    try:
        download(url, temporary, label=label, size=size, timeout=60, failure=FaceModelError)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def acquire_model(path: Path) -> None:
    if path.exists() or path.is_symlink():
        verified_model(path)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = _download(MODEL_URL, path.parent, "BlazeFace", MODEL_SIZE)
    try:
        _publish(temporary, path, MODEL_SIZE, MODEL_SHA256)
    finally:
        temporary.unlink(missing_ok=True)


def acquire_library(library: PinnedLibrary, root: Path) -> None:
    path = root / library.soname
    if path.exists() or path.is_symlink():
        _verify(path, library.size, library.sha256)
        return
    root.mkdir(parents=True, exist_ok=True)
    temporary = _download(library.url, root, library.package, library.package_size)
    try:
        package = _verify(temporary, library.package_size, library.package_sha256)
        temporary.write_bytes(package_member(package, _LIBRARY_DIRECTORY + library.member))
        _publish(temporary, path, library.size, library.sha256)
    finally:
        temporary.unlink(missing_ok=True)


def acquire_face_assets(model: Path | None = None, libraries: Path | None = None) -> None:
    acquire_model(model or default_model_path())
    for library in GL_LIBRARIES:
        acquire_library(library, libraries or default_library_root())


if __name__ == "__main__":
    acquire_face_assets()
    print(f"Face model ready: {MODEL_NAME} {MODEL_VERSION} SHA256={MODEL_SHA256}")
    print(f"OpenGL loader ready: libglvnd {GLVND_VERSION}")
