"""What the asset search compares (US-412): one text and, for b-roll, one picture of each asset."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

FRAME_SIDE = 224
FRAME_BYTES = FRAME_SIDE * FRAME_SIDE * 3

Vector = Sequence[float]

# In front of the name, so that a short name such as "Rise" is read as music and not as a verb.
_LABELS = {
    "music": "Music",
    "sound_effect": "Sound effect",
    "broll": "Video background",
    "icon": "Icon",
}


class EmbeddingModelError(Exception):
    """A pinned embedding model is missing or is not the pinned one."""


@dataclass(frozen=True)
class EmbeddingModel:
    """Vectors can be compared only when both values are equal. `name` also states the quantization
    and the version of the input, so a change of either gives new vectors."""

    name: str
    revision: str


@dataclass(frozen=True)
class PendingAsset:
    asset_id: str
    category: str
    name: str
    description: str | None
    tags: tuple[str, ...]
    moods: tuple[str, ...]
    needs_text: bool
    needs_picture: bool


@dataclass(frozen=True)
class PendingQuery:
    text: str
    # Whether the category of the search also has pictures to compare.
    pictures: bool


class AssetEmbedder(Protocol):
    @property
    def text_model(self) -> EmbeddingModel: ...

    @property
    def picture_model(self) -> EmbeddingModel: ...

    def text(self, value: str) -> Vector:
        """A text, to compare with the texts of assets."""
        ...

    def picture_query(self, value: str) -> Vector:
        """A text, to compare with pictures."""
        ...

    def picture(self, pixels: bytes) -> Vector: ...


class AssetSearchStore(Protocol):
    def next_asset(
        self, text: EmbeddingModel, picture: EmbeddingModel, skip: Sequence[str]
    ) -> PendingAsset | None: ...

    def frame(self, asset_id: str) -> bytes: ...

    def save_text(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None: ...

    def save_picture(self, asset_id: str, model: EmbeddingModel, vector: Vector) -> None: ...

    def query(self, query_id: str) -> PendingQuery | None: ...

    def answer_query(
        self,
        query_id: str,
        text: tuple[EmbeddingModel, Vector],
        picture: tuple[EmbeddingModel, Vector] | None,
    ) -> None:
        """Replaces the text of the query with its vectors."""
        ...

    def delete_expired_queries(self) -> None: ...


def asset_text(asset: PendingAsset) -> str:
    """Change the version in the name of the text model when this changes."""
    words = ", ".join(word.replace("-", " ") for word in (*asset.moods, *asset.tags))
    parts = [f"{_LABELS.get(asset.category, 'Asset')}: {asset.name}.", f"{words}." if words else ""]
    return " ".join(part for part in (*parts, asset.description or "") if part)
