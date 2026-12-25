"""US-203: the detector against the labelled clips in tests/fixtures/disfluency.

The labels are the implementer's, made from the transcript text and pending human
review; the rule is in the README there. They are not evaluation gold.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, NamedTuple

import pytest

from editagent_ai_worker.domain.analysis.disfluency import detect_disfluencies
from editagent_ai_worker.domain.analysis.transcription import Word
from editagent_ai_worker.infrastructure.disfluency_lexicons import load_lexicons

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "tests/fixtures/disfluency"


class Score(NamedTuple):
    correct: int
    detected: int
    found: int
    labelled: int


def read(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(value, dict)
    return value


def transcript(labels: dict[str, Any]) -> tuple[str, tuple[Word, ...]]:
    name = labels["transcript"]
    document = read(ROOT / name if "/" in name else FIXTURES / name)
    rows = [
        (w["text"], w["startUs"], w["endUs"]) if isinstance(w, dict) else tuple(w)
        for w in document["words"]
    ]
    return document["language"], tuple(Word(t, int(a), int(b), 1.0) for t, a, b in rows)


def score(clip: str) -> Score:
    labels = read(FIXTURES / f"{clip}.labels.json")
    language, words = transcript(labels)
    marked: set[int] = set()
    for label in labels["labels"]:
        run = range(label["firstWord"], label["lastWord"] + 1)
        assert " ".join(words[i].text.strip() for i in run) == label["text"]
        assert marked.isdisjoint(run)
        marked.update(run)
    spans = detect_disfluencies(words, language, load_lexicons())
    detected = [
        {i for i, w in enumerate(words) if s.start_us <= w.start_us and w.end_us <= s.end_us}
        for s in spans
    ]
    covered: set[int] = set().union(*detected)
    return Score(
        correct=sum(run <= marked for run in detected),
        detected=len(detected),
        found=sum(
            covered.issuperset(range(x["firstWord"], x["lastWord"] + 1)) for x in labels["labels"]
        ),
        labelled=len(labels["labels"]),
    )


# The exact scores of these rules: a rule or lexicon change has to restate them. No clip is blind
# for the present rules: they were changed after the podcast had been scored (see the README).
SCORES = {
    "commons-195436491": Score(correct=13, detected=15, found=13, labelled=59),
    "commons-148215183": Score(correct=1, detected=1, found=1, labelled=6),
    "commons-82236797": Score(correct=1, detected=1, found=1, labelled=3),
}


@pytest.mark.parametrize("clip", sorted(SCORES))
def test_scores_on_labelled_clips(clip: str) -> None:
    result = score(clip)
    assert result == SCORES[clip]
    assert result.correct / result.detected >= 0.85


def test_every_label_file_is_scored_and_marked_as_pending_review() -> None:
    files = {
        path.name.removesuffix(".labels.json"): path for path in FIXTURES.glob("*.labels.json")
    }
    assert files.keys() == SCORES.keys()
    for path in files.values():
        assert read(path)["status"] == "implementer_labelled_pending_human_review"
