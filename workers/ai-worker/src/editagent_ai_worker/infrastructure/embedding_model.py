"""Build/setup-only acquisition of the pinned embedding models; inference stays offline.

Text: sentence-transformers/paraphrase-multilingual-mpnet-base-v2 (Apache-2.0), 768 dimensions.
Picture: google/siglip2-base-patch16-224 (Apache-2.0) in the ONNX export of onnx-community, 768
dimensions. Its text side is multilingual, so an Arabic query is compared with pictures directly.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

from editagent_ai_worker.domain.asset_search import EmbeddingModel, EmbeddingModelError
from editagent_ai_worker.infrastructure.pinned_download import download

MODEL_HOST = "https://huggingface.co"
BUNDLE = "v1"


@dataclass(frozen=True)
class PinnedFile:
    repository: str
    revision: str
    path: str
    size: int
    sha256: str


_TEXT = (
    "sentence-transformers/paraphrase-multilingual-mpnet-base-v2",
    "4328cf26390c98c5e3c738b4460a05b95f4911f5",
)
_PICTURE = (
    "onnx-community/siglip2-base-patch16-224-ONNX",
    "dedd1e35000301332db9d8d769b3c0f9d5af72ad",
)
FILES = {
    "text.onnx": PinnedFile(
        *_TEXT,
        "onnx/model_quint8_avx2.onnx",
        278_802_503,
        "82f6b58b509e6f87a3c181fd08a94376499faa6c344eea0b36214d47d3943e61",
    ),
    "text-tokenizer.json": PinnedFile(
        *_TEXT,
        "tokenizer.json",
        9_081_518,
        "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
    ),
    "picture-query.onnx": PinnedFile(
        *_PICTURE,
        "onnx/text_model_int8.onnx",
        283_438_275,
        "3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400",
    ),
    "picture-query-tokenizer.json": PinnedFile(
        *_PICTURE,
        "tokenizer.json",
        34_363_039,
        "cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322",
    ),
    "picture.onnx": PinnedFile(
        *_PICTURE,
        "onnx/vision_model_int8.onnx",
        94_553_333,
        "0dd31785a2713f1113ef2272472165c69d580473dae38d7b47568ac587795e70",
    ),
}
# The last part is the version of the input: `asset_text` and the frame of the media worker.
TEXT_MODEL = EmbeddingModel("paraphrase-multilingual-mpnet-base-v2/quint8/text-1", _TEXT[1])
PICTURE_MODEL = EmbeddingModel("siglip2-base-patch16-224/int8/frame-1", _PICTURE[1])


class EmbeddingSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EDITAGENT_EMBEDDING_", extra="forbid")
    model_root: Path = Path(sys.prefix) / "share" / "editagent" / "embedding-models"


def verify_embedding_models(root: Path) -> Path:
    """The directory of the verified files."""
    directory = root / BUNDLE
    if directory.is_symlink() or not directory.is_dir():
        raise EmbeddingModelError("Pinned embedding models are unavailable; run their setup")
    for name, pinned in FILES.items():
        file = directory / name
        if file.is_symlink() or not file.is_file() or file.stat().st_size != pinned.size:
            raise EmbeddingModelError(f"Pinned embedding model file {name} is invalid")
        with file.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != pinned.sha256:
                raise EmbeddingModelError(f"Pinned embedding model file {name} checksum mismatch")
    return directory


def acquire(root: Path) -> None:
    if (root / BUNDLE).exists():
        verify_embedding_models(root)
        return
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="embedding-build-", dir=root) as temporary:
        staging = Path(temporary) / BUNDLE
        staging.mkdir()
        for name, pinned in FILES.items():
            download(
                f"{MODEL_HOST}/{pinned.repository}/resolve/{pinned.revision}/{pinned.path}",
                staging / name,
                label=f"Embedding model {name}",
                size=pinned.size,
                timeout=120,
                failure=EmbeddingModelError,
            )
        # Checks the digests before the files get their final name.
        verify_embedding_models(Path(temporary))
        try:
            os.rename(staging, root / BUNDLE)
        except OSError:
            # Another setup was first. A directory that is not the pinned one still fails.
            verify_embedding_models(root)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    root = parser.parse_args().root
    acquire(root)
    print(f"Embedding models ready: {TEXT_MODEL.name}, {PICTURE_MODEL.name}")


if __name__ == "__main__":
    main()
