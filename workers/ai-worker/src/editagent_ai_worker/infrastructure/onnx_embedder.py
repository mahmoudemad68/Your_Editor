"""CPU ONNX adapter of the two pinned embedding models. It opens no network connection."""

from __future__ import annotations

from collections.abc import Mapping
from functools import cached_property
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort  # type: ignore[import-untyped]
from tokenizers import Tokenizer

from editagent_ai_worker.domain.asset_search import (
    FRAME_BYTES,
    FRAME_SIDE,
    EmbeddingModel,
    EmbeddingModelError,
    Vector,
)
from editagent_ai_worker.infrastructure.embedding_model import PICTURE_MODEL, TEXT_MODEL

# The limits that the models were trained with. Longer texts are cut.
TEXT_TOKENS = 128
PICTURE_QUERY_TOKENS = 64


class OnnxAssetEmbedder:
    """Loads a model when it is first needed: together they take about 900 MB of memory, and a
    worker without assets needs none of them."""

    text_model: EmbeddingModel = TEXT_MODEL
    picture_model: EmbeddingModel = PICTURE_MODEL

    def __init__(self, directory: Path) -> None:
        self._directory = directory

    def text(self, value: str) -> Vector:
        encoded = self._text_tokenizer.encode(value)
        mask = np.array([encoded.attention_mask], np.int64)
        tokens = _run(
            self._text_session,
            "last_hidden_state",
            {"input_ids": np.array([encoded.ids], np.int64), "attention_mask": mask},
        )
        # Mean pooling over the tokens, as the model card prescribes.
        weights = mask[..., None].astype(np.float32)
        return _unit((tokens * weights).sum(axis=1)[0] / weights.sum())

    def picture_query(self, value: str) -> Vector:
        # The model was trained on lower-case text.
        ids = np.array([self._picture_tokenizer.encode(value.lower()).ids], np.int64)
        return _unit(_run(self._picture_query_session, "pooler_output", {"input_ids": ids})[0])

    def picture(self, pixels: bytes) -> Vector:
        if len(pixels) != FRAME_BYTES:
            raise ValueError("A frame has another size than the picture model expects")
        image = np.frombuffer(pixels, np.uint8).reshape(1, FRAME_SIDE, FRAME_SIDE, 3)
        scaled = (image.astype(np.float32) / 255 - 0.5) / 0.5
        output = _run(
            self._picture_session, "pooler_output", {"pixel_values": scaled.transpose(0, 3, 1, 2)}
        )
        return _unit(output[0])

    @cached_property
    def _text_tokenizer(self) -> Tokenizer:
        tokenizer = _tokenizer(self._directory / "text-tokenizer.json")
        tokenizer.enable_truncation(TEXT_TOKENS)
        tokenizer.no_padding()
        return tokenizer

    @cached_property
    def _picture_tokenizer(self) -> Tokenizer:
        tokenizer = _tokenizer(self._directory / "picture-query-tokenizer.json")
        tokenizer.enable_truncation(PICTURE_QUERY_TOKENS)
        # The model reads a fixed length and has no attention mask.
        tokenizer.enable_padding(length=PICTURE_QUERY_TOKENS, pad_id=0, pad_token="<pad>")
        return tokenizer

    @cached_property
    def _text_session(self) -> Any:
        return _session(self._directory / "text.onnx")

    @cached_property
    def _picture_query_session(self) -> Any:
        return _session(self._directory / "picture-query.onnx")

    @cached_property
    def _picture_session(self) -> Any:
        return _session(self._directory / "picture.onnx")


def _tokenizer(path: Path) -> Tokenizer:
    try:
        return Tokenizer.from_file(str(path))
    except Exception as exc:
        raise EmbeddingModelError("An embedding tokenizer could not be loaded") from exc


def _session(path: Path) -> Any:
    options = ort.SessionOptions()
    options.inter_op_num_threads = 1
    # The container has two CPUs, and a transcription can run at the same time.
    options.intra_op_num_threads = 2
    options.enable_cpu_mem_arena = False
    options.log_severity_level = 4
    try:
        return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    except Exception as exc:
        raise EmbeddingModelError("An embedding model could not be loaded") from exc


def _run(session: Any, output: str, inputs: Mapping[str, Any]) -> Any:
    return session.run([output], dict(inputs))[0]


def _unit(vector: Any) -> Vector:
    length = float(np.linalg.norm(vector))
    if not np.isfinite(length) or length == 0:
        raise ValueError("The embedding model gave no direction")
    return [float(value) for value in vector / length]
