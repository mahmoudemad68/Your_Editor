"""Transcript section of MediaAnalysis 1.3; the segment/word representation is that of 1.0.

Language observations (1.2) and disfluency marks (1.3) are additions beside the words. They never
change the text or the times.
"""

from typing import Any

from editagent_ai_worker.contracts.media_analysis_v1_3_generated import Transcript as Contract
from editagent_ai_worker.domain.analysis.disfluency import (
    DETECTOR_VERSION,
    detect_disfluencies,
)
from editagent_ai_worker.domain.analysis.transcription import Transcript
from editagent_ai_worker.infrastructure.asr_model import model_identity
from editagent_ai_worker.infrastructure.disfluency_lexicons import load_lexicons


def to_document(transcript: Transcript) -> dict[str, Any]:
    segments = []
    for index, word in enumerate(transcript.words):
        value = {
            "text": word.text,
            "startUs": str(word.start_us),
            "endUs": str(word.end_us),
            "confidence": word.confidence,
        }
        segments.append({"id": f"word-{index}", **value, "words": [dict(value)]})
    data: dict[str, Any] = {
        "language": transcript.language,
        "languageConfidence": transcript.language_confidence,
        "segments": segments,
    }
    if transcript.language_segments:
        evidence = []
        for segment in transcript.language_segments:
            entry: dict[str, Any] = {
                "startUs": str(segment.start_us),
                "endUs": str(segment.end_us),
                "method": "ct2-source-context-v1",
                "scope": "audio_context_not_word_language",
                "model": model_identity(segment.model),
                "status": segment.status,
            }
            if segment.status == "dominant":
                entry.update(language=segment.languages[0], confidence=segment.confidence)
            evidence.append(entry)
        data["languageSegments"] = evidence
    lexicons = load_lexicons()
    data["disfluencies"] = {
        "detectorVersion": DETECTOR_VERSION,
        "lexicons": [{"language": x.language, "version": x.version} for x in lexicons],
        "spans": [
            {
                "type": span.type,
                "startUs": str(span.start_us),
                "endUs": str(span.end_us),
                "confidence": span.confidence,
            }
            for span in detect_disfluencies(
                transcript.words, transcript.language, lexicons, transcript.language_segments
            )
        ],
    }
    return Contract.model_validate(data).model_dump(mode="json", exclude_unset=True)
