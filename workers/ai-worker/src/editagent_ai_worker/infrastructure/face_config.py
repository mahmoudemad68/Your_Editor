"""Process-level typed settings. Defaults are configuration, not adapter constants."""

from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict

from editagent_ai_worker.domain.analysis.faces import FaceModelError, FaceTrackingConfiguration
from editagent_ai_worker.infrastructure.face_model import default_library_root, default_model_path


class FaceSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EDITAGENT_FACES_", extra="forbid", env_file=None)
    samples_per_second: int = Field(default=5, ge=1, le=10)
    detection_confidence: float = Field(default=0.3, gt=0, lt=1, allow_inf_nan=False)
    start_confidence: float = Field(default=0.5, gt=0, lt=1, allow_inf_nan=False)
    min_iou: float = Field(default=0.2, gt=0, lt=1, allow_inf_nan=False)
    max_gap_us: int = Field(default=1_000_000, ge=1, le=10_000_000)
    min_observations: int = Field(default=5, ge=1, le=1_000)
    smoothing_us: int = Field(default=300_000, ge=0, le=2_000_000)
    device: Literal["cpu", "gpu"] = "cpu"
    timeout_ms: int = Field(default=1_200_000, ge=1, le=1_800_000)
    library_root: Path = Field(default_factory=default_library_root)
    model_path: Path = Field(default_factory=default_model_path)

    def tracking(self) -> FaceTrackingConfiguration:
        if self.detection_confidence > self.start_confidence:
            raise ValueError("A track cannot start below the detection threshold")
        return FaceTrackingConfiguration(
            1_000_000 // self.samples_per_second,
            self.start_confidence,
            self.min_iou,
            self.max_gap_us,
            self.min_observations,
            self.smoothing_us,
        )


def load_face_settings() -> FaceSettings:
    try:
        settings = FaceSettings()
        settings.tracking()  # Cross-field constraints validated at startup.
        return settings
    except (ValueError, ValidationError) as exc:
        raise FaceModelError("Invalid face analysis configuration") from exc
