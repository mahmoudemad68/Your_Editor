"""Loads the versioned filler lexicons that ship as data files in `lexicons/`."""

from __future__ import annotations

from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from editagent_ai_worker.domain.analysis.disfluency import (
    FillerEntry,
    Lexicon,
    normalize,
    spelling,
)

# A data file is used only at the version named here, and tests pin each version's content. The
# transcript identity in packages/analysis-core/src/identity.ts names the same versions.
LEXICON_VERSIONS = {"ar": "1.1.0", "en": "1.1.0"}
_DIRECTORY = Path(__file__).resolve().parent / "lexicons"

Words = Annotated[list[str], Field(max_length=500)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class _Filler(_Strict):
    text: str = Field(min_length=1, max_length=64)
    word_class: Literal["always", "context"] = Field(alias="class")
    confidence: float = Field(gt=0, le=1)
    elongated: bool = False
    set_off: Literal["none", "before", "after", "either", "both"] | None = Field(
        default=None, alias="setOff"
    )
    not_after: Words = Field(default=[], alias="notAfter")
    not_before: Words = Field(default=[], alias="notBefore")
    not_near: Words = Field(default=[], alias="notNear")

    @model_validator(mode="after")
    def ambiguous_words_need_a_rule(self) -> _Filler:
        if self.word_class == "context" and (
            self.set_off is None
            or (self.set_off == "none" and not (self.not_after and self.not_before))
        ):
            raise ValueError("A context-dependent filler needs a context rule")
        if self.word_class == "always" and self.set_off is not None:
            raise ValueError("An unconditional filler has no set-off rule")
        return self


class _File(_Strict):
    language: str = Field(pattern=r"^[a-z]{2,3}$")
    version: str = Field(pattern=r"^[0-9]+\.[0-9]+\.[0-9]+$")
    script: Literal["latin", "arabic"]
    pause_us: str = Field(pattern=r"^[1-9][0-9]{0,6}$", alias="pauseUs")
    fillers: list[_Filler] = Field(min_length=1, max_length=200)
    function_words: Words = Field(alias="functionWords")
    allowed_repeats: Words = Field(alias="allowedRepeats")
    link_words: Words = Field(alias="linkWords")
    restart_anchors: Words = Field(alias="restartAnchors")
    dangling_words: Words = Field(alias="danglingWords")
    unfinished_words: Words = Field(alias="unfinishedWords")
    strandable_words: Words = Field(alias="strandableWords")
    subject_adverbs: Words = Field(alias="subjectAdverbs")
    joining_words: Words = Field(alias="joiningWords")
    subordinators: Words


def _keys(words: list[str], fold: Callable[[str], str] = normalize) -> frozenset[str]:
    keys = frozenset(fold(word) for word in words)
    if "" in keys:
        raise ValueError("A lexicon word has no letters")
    return keys


def parse_lexicon(document: str | bytes) -> Lexicon:
    data = _File.model_validate_json(document)
    entries = tuple(
        FillerEntry(
            words=tuple(normalize(word) for word in item.text.split()),
            confidence=item.confidence,
            always=item.word_class == "always",
            elongated=item.elongated,
            set_off=item.set_off or "none",
            not_after=_keys(item.not_after),
            not_before=_keys(item.not_before),
            not_near=_keys(item.not_near),
        )
        for item in data.fillers
    )
    if any(not all(entry.words) for entry in entries):
        raise ValueError("A filler has no letters")
    if len({entry.words for entry in entries}) != len(entries):
        raise ValueError("Two filler entries match the same words")
    joining = _keys(data.joining_words)
    if joining & _keys(data.unfinished_words + data.strandable_words + data.subject_adverbs):
        raise ValueError("A joining word follows a complete clause, so it cannot end an attempt")
    subordinators = _keys(data.subordinators)
    if any(key.count(" ") > 1 for key in subordinators):
        raise ValueError("A subordinator has at most two words")
    return Lexicon(
        language=data.language,
        version=data.version,
        script=data.script,
        pause_us=int(data.pause_us),
        # The longest phrase wins, whatever its place in the file.
        fillers=tuple(sorted(entries, key=lambda entry: -len(entry.words))),
        function_words=_keys(data.function_words),
        allowed_repeats=_keys(data.allowed_repeats, spelling),
        link_words=_keys(data.link_words),
        restart_anchors=_keys(data.restart_anchors),
        dangling_words=_keys(data.dangling_words),
        unfinished_words=_keys(data.unfinished_words, spelling),
        strandable_words=_keys(data.strandable_words),
        subject_adverbs=_keys(data.subject_adverbs),
        joining_words=joining,
        subordinators=subordinators,
    )


@lru_cache(maxsize=1)
def load_lexicons() -> tuple[Lexicon, ...]:
    lexicons = tuple(
        parse_lexicon((_DIRECTORY / f"{language}.json").read_bytes())
        for language in sorted(LEXICON_VERSIONS)
    )
    if {lexicon.language: lexicon.version for lexicon in lexicons} != LEXICON_VERSIONS:
        raise ValueError("A lexicon file does not have the declared version")
    return lexicons
