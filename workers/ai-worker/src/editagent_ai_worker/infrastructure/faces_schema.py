"""Canonical faces-section serialization; the shared schema stays in packages/schemas."""

from __future__ import annotations

from typing import Any

from editagent_ai_worker.domain.analysis.faces import FaceAnalysis, FaceBox

# About a tenth of a pixel on a 1080p source: finer digits only grow the document.
_SCALE = 10_000


def _box(box: FaceBox) -> dict[str, float]:
    left = min(_SCALE - 1, round(box.left * _SCALE))
    top = min(_SCALE - 1, round(box.top * _SCALE))
    # Integer edges first: x + width can then never exceed 1.
    width = max(1, round(box.right * _SCALE) - left)
    height = max(1, round(box.bottom * _SCALE) - top)
    return {
        "x": left / _SCALE,
        "y": top / _SCALE,
        "width": width / _SCALE,
        "height": height / _SCALE,
    }


def to_document(value: FaceAnalysis) -> dict[str, Any]:
    return {
        "tracks": [
            {
                "id": track.track_id,
                "startUs": str(track.start_us),
                "endUs": str(track.end_us),
                "observations": [
                    {
                        "atUs": str(observation.at_us),
                        "boundingBox": _box(observation.box),
                        "confidence": round(observation.confidence, 4),
                    }
                    for observation in track.observations
                ],
            }
            for track in value.tracks
        ]
    }
