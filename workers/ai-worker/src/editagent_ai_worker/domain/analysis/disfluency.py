"""Rule-based filler, repetition and restart marks over transcript words.

A pure function of the words, their times and the declared languages: no model, clock, randomness or
I/O. The lexicons are data that the caller supplies. Every span is a run of whole words and no word
belongs to two spans, so spans are ordered and disjoint by construction.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Literal

from .language_evidence import LanguageSegment
from .transcription import Word

DETECTOR_VERSION = "us203-v2"
MAX_WORDS = 54_000  # The transcript contract's ceiling, above the 36,000-word product limit.
MAX_NGRAM = 8  # Longest repeated phrase, in words.
MAX_LEAD = 5  # Longest beginning, in words, that an abandoned attempt and its restart share.
WINDOW_US = 10_000_000  # Both copies of a repetition, or an attempt and its restart, fit in this.
MAX_GAP_US = 3_000_000  # A longer silence between them reads as a deliberate second statement.
CLAUSE_WORDS = 12  # How far back a rule looks for the subordinator that opened a clause.
NEAR_WORDS = 4  # How far, in words, `not_near` reaches to each side of a filler.

DisfluencyType = Literal["filler", "repetition", "restart"]
SetOff = Literal["none", "before", "after", "either", "both"]

_TA_MARBUTA = str.maketrans("ة", "ه")
_ARABIC_LETTERS = str.maketrans("أإآٱى", "ااااي")
_TATWEEL = "ـ"
_HYPHENS = "-‐‑–—"
_SOFT_BREAK = ",،;؛:…" + _HYPHENS
_HARD_BREAK = ".?!؟۔"
_CONTINUATION = re.compile(f"[{_HYPHENS}][^\\W_]")


@dataclass(frozen=True)
class FillerEntry:
    """`always` marks a sound with no other meaning; anything else must pass its context rules."""

    words: tuple[str, ...]
    confidence: float
    always: bool = False
    elongated: bool = False
    set_off: SetOff = "both"
    not_after: frozenset[str] = frozenset()
    not_before: frozenset[str] = frozenset()
    not_near: frozenset[str] = frozenset()  # Within NEAR_WORDS on either side, across commas too.


@dataclass(frozen=True)
class Lexicon:
    language: str
    version: str
    script: Literal["latin", "arabic"]
    pause_us: int
    fillers: tuple[FillerEntry, ...]
    function_words: frozenset[str] = frozenset()
    allowed_repeats: frozenset[str] = frozenset()  # Spellings, not keys: see `spelling`.
    link_words: frozenset[str] = frozenset()
    restart_anchors: frozenset[str] = frozenset()
    dangling_words: frozenset[str] = frozenset()  # Said twice, almost always a stutter.
    # How a clause can stop when the speaker abandons it. Nothing complete ends with an unfinished
    # word: "the". On a strandable word it may be complete: "if you want to". An adverb proves
    # something only straight after the subject: "you really". Joining words are none of these:
    # the clause before "and", "because" or "that" is complete, however long the speaker waits.
    unfinished_words: frozenset[str] = frozenset()  # Spellings: علي is a name, على is "on".
    strandable_words: frozenset[str] = frozenset()
    subject_adverbs: frozenset[str] = frozenset()
    joining_words: frozenset[str] = frozenset()
    subordinators: frozenset[str] = frozenset()  # One word, or two with a space: "in case".


@dataclass(frozen=True)
class DisfluencySpan:
    type: DisfluencyType
    start_us: int
    end_us: int
    confidence: float


@dataclass(frozen=True)
class _Token:
    key: str  # For looking a word up in a lexicon.
    form: str  # For deciding that two words are the same one.
    start_us: int
    end_us: int
    lexicon: Lexicon | None
    numeric: bool
    acronym: bool
    letter_name: bool  # "Plan A": inside a sentence, the article has no capital.
    cut_off: bool  # The recognizer wrote a trailing hyphen or dash: "go-".
    soft_break: bool  # A comma, dash or ellipsis follows.
    hard_break: bool  # A sentence ends here.


@dataclass
class _Marks:
    owner: list[DisfluencyType | None]
    spans: list[DisfluencySpan] = field(default_factory=list)


def spelling(text: str) -> str:
    """The form in which two words are the same word. The stored transcript text is never changed.

    Compatibility forms and case are folded; invisible direction marks, Arabic vowel signs and
    tatweel are dropped; ta marbuta counts as ha; outer punctuation is removed. Inner apostrophes
    and hyphens stay, so "uh-huh" is not "uh". Hamza and alef maqsura stay, because they tell words
    apart: علي is a name and على is "on".
    """
    folded = unicodedata.normalize("NFKC", text).replace("’", "'").casefold()
    kept = "".join(
        c
        for c in unicodedata.normalize("NFKC", folded)
        if c != _TATWEEL
        and unicodedata.category(c) != "Cf"
        and not (unicodedata.category(c) == "Mn" and "؀" <= c <= "ۿ")
    ).translate(_TA_MARBUTA)
    start, end = 0, len(kept)
    while start < end and not kept[start].isalnum():
        start += 1
    while end > start and not (kept[end - 1].isalnum() or unicodedata.combining(kept[end - 1])):
        end -= 1
    return kept[start:end]


def normalize(text: str) -> str:
    """The lexicon key of one word: its spelling with alef forms and alef maqsura unified."""
    return spelling(text).translate(_ARABIC_LETTERS)


def _script(key: str) -> str | None:
    for c in key:
        if "؀" <= c <= "ۿ":
            return "arabic"
        if c.isalpha():
            return "latin" if unicodedata.name(c, "").startswith("LATIN") else None
    return None


def _collapse(key: str) -> str:
    return re.sub(r"(.)\1+", r"\1", key)


def _tokens(
    words: Sequence[Word],
    language: str,
    language_segments: Sequence[LanguageSegment],
    lexicons: Sequence[Lexicon],
) -> list[_Token]:
    # The recognizer can write one hyphenated word as two: " uh" and "-huh". It stays one here.
    units: list[tuple[str, int, int]] = []
    for word in words:
        if units and _CONTINUATION.match(word.text):
            text, start, _ = units[-1]
            units[-1] = (text + word.text, start, word.end_us)
        else:
            units.append((word.text, word.start_us, word.end_us))
    tokens: list[_Token] = []
    supported = {x.language for x in lexicons}
    segment = 0
    for text, start_us, end_us in units:
        while segment < len(language_segments) and (language_segments[segment].end_us <= start_us):
            segment += 1
        spoken = {language}
        if segment < len(language_segments) and language_segments[segment].start_us < end_us:
            observed = set(language_segments[segment].languages)
            # Where only languages without a lexicon were heard, the document's own list is not
            # used either: the German "um" is a word.
            spoken = spoken | observed if not observed or observed & supported else observed
        form = spelling(text)
        key = form.translate(_ARABIC_LETTERS)
        script = _script(key)
        visible = "".join(c for c in text if unicodedata.category(c) != "Cf").strip()
        # Closing quotes and brackets may follow the mark: `right?"`.
        tail = visible.rstrip("\"'”’»)]")
        ellipsis = tail.endswith(("...", "…"))
        letters = [c for c in visible if c.isalpha()]
        tokens.append(
            _Token(
                key=key,
                form=form,
                start_us=start_us,
                end_us=end_us,
                lexicon=next(
                    (x for x in lexicons if x.language in spoken and x.script == script), None
                ),
                numeric=any(c.isdigit() for c in key),
                acronym=len(letters) > 1 and all(c.isupper() for c in letters),
                letter_name=letters == ["A"] and bool(tokens) and not tokens[-1].hard_break,
                cut_off=bool(key) and tail.endswith(tuple(_HYPHENS)),
                soft_break=ellipsis or tail.endswith(tuple(_SOFT_BREAK)),
                hard_break=not ellipsis and tail.endswith(tuple(_HARD_BREAK)),
            )
        )
    return tokens


def _mark(
    marks: _Marks,
    tokens: Sequence[_Token],
    indexes: Iterable[int],
    kind: DisfluencyType,
    confidence: float,
) -> None:
    """One span per unbroken run, so a filler inside an abandoned phrase keeps its own span."""
    runs: list[list[int]] = []
    for index in indexes:
        if runs and runs[-1][1] == index - 1:
            runs[-1][1] = index
        else:
            runs.append([index, index])
        marks.owner[index] = kind
    marks.spans.extend(
        DisfluencySpan(kind, tokens[first].start_us, tokens[last].end_us, confidence)
        for first, last in runs
    )


def _entry_at(
    tokens: Sequence[_Token], marks: _Marks, index: int, entry: FillerEntry, lexicon: Lexicon
) -> bool:
    if index + len(entry.words) > len(tokens):
        return False
    for offset, expected in enumerate(entry.words):
        token = tokens[index + offset]
        if marks.owner[index + offset] or token.lexicon is not lexicon or token.acronym:
            return False
        if token.key != expected and not (
            entry.elongated
            and len(token.key) > len(expected)
            and _collapse(token.key) == _collapse(expected)
        ):
            return False
        if offset and tokens[index + offset - 1].hard_break:
            return False
    after = index + len(entry.words)
    if entry.not_near and _near_words(tokens, index, after) & entry.not_near:
        return False
    # A written break separates the neighbour, so it no longer builds a phrase with the entry.
    return not (
        (index > 0 and not _breaks(tokens[index - 1]) and tokens[index - 1].key in entry.not_after)
        or (
            after < len(tokens)
            and not _breaks(tokens[after - 1])
            and tokens[after].key in entry.not_before
        )
    )


def _breaks(token: _Token) -> bool:
    return token.soft_break or token.hard_break


def _near_words(tokens: Sequence[_Token], first: int, after: int) -> set[str]:
    """The words around tokens[first:after] in the same sentence: "like, share and subscribe"."""
    near = set()
    for index in range(first - 1, max(-1, first - 1 - NEAR_WORDS), -1):
        if tokens[index].hard_break:
            break
        near.add(tokens[index].key)
    for index in range(after, min(len(tokens), after + NEAR_WORDS)):
        if tokens[index - 1].hard_break:
            break
        near.add(tokens[index].key)
    return near


def _boundary(tokens: Sequence[_Token], marks: _Marks, right: int, pause_us: int) -> bool:
    """Whether the word at `right` is set off from the one before it."""
    if right == 0 or right == len(tokens):
        return True
    left = tokens[right - 1]
    return (
        _breaks(left)
        or "filler" in (marks.owner[right - 1], marks.owner[right])
        or tokens[right].start_us - left.end_us >= pause_us
    )


def _mark_fillers(tokens: Sequence[_Token], marks: _Marks, always: bool) -> None:
    index = 0
    while index < len(tokens):
        lexicon = tokens[index].lexicon
        if lexicon is None:
            index += 1
            continue
        step = 1
        for entry in lexicon.fillers:
            if entry.always != always or not _entry_at(tokens, marks, index, entry, lexicon):
                continue
            last = index + len(entry.words) - 1
            if not always:
                if tokens[last].hard_break and (index == 0 or tokens[index - 1].hard_break):
                    continue  # A sentence of its own is an answer, not a filler.
                before = _boundary(tokens, marks, index, lexicon.pause_us)
                after = _boundary(tokens, marks, last + 1, lexicon.pause_us)
                if not {
                    "none": True,
                    "before": before,
                    "after": after,
                    "either": before or after,
                    "both": before and after,
                }[entry.set_off]:
                    continue
            step = last + 1 - index
            _mark(marks, tokens, range(index, index + step), "filler", entry.confidence)
            break
        index += step


def _open(marks: _Marks) -> list[int]:
    return [index for index, taken in enumerate(marks.owner) if taken is None]


def _near(first: _Token, last: _Token, restart: _Token, final: _Token) -> bool:
    return (
        restart.start_us - last.end_us <= MAX_GAP_US and final.end_us - first.start_us <= WINDOW_US
    )


def _subordinate(tokens: Sequence[_Token], order: Sequence[int], position: int) -> bool:
    """Whether a subordinator opened the clause that the word at `position` continues."""
    for before in range(position - 1, max(-1, position - 1 - CLAUSE_WORDS), -1):
        token = tokens[order[before]]
        if _breaks(token):
            return False
        if token.lexicon is None:
            continue
        if token.key in token.lexicon.subordinators:
            return True
        if before > 0 and not _breaks(tokens[order[before - 1]]):
            pair = f"{tokens[order[before - 1]].key} {token.key}"
            if pair in token.lexicon.subordinators:
                return True
    return False


def _mark_cut_offs(tokens: Sequence[_Token], marks: _Marks) -> None:
    """A cut-off word whose restart is visible: "I was go- I was going", "wiki- Wikidata"."""
    order = _open(marks)
    for position in range(len(order) - 1):
        cut = tokens[order[position]]
        if not cut.cut_off or cut.lexicon is None or cut.numeric or marks.owner[order[position]]:
            continue
        for lead in range(min(MAX_LEAD, position), -1, -1):
            first, restart = position - lead, position + 1
            if restart + lead >= len(order):
                continue
            attempt = [tokens[i] for i in order[first:position]]
            again = [tokens[i] for i in order[restart : restart + lead]]
            resumed = tokens[order[restart + lead]]
            completes = resumed.form.startswith(cut.form)
            if (
                [t.form for t in attempt] != [t.form for t in again]
                or not all(t.key and not t.hard_break for t in attempt)
                or any(marks.owner[i] for i in order[first:position])
                or not _near(attempt[0] if attempt else cut, cut, tokens[order[restart]], resumed)
                # Alone, a shared beginning is the only evidence; an equal word is a repetition.
                or (lead == 0 and not (completes and len(resumed.form) > len(cut.form)))
            ):
                continue
            _mark(
                marks,
                tokens,
                order[first : position + 1],
                "restart",
                0.9 if completes else 0.75,
            )
            break


def _repeats(
    tokens: Sequence[_Token], marks: _Marks, order: Sequence[int], start: int, size: int
) -> bool:
    if start + 2 * size > len(order):
        return False
    copies = [tokens[i] for i in order[start : start + 2 * size]]
    first, second = copies[:size], copies[size:]
    lexicon = first[0].lexicon
    if (
        lexicon is None
        or any(
            a.form != b.form or a.letter_name != b.letter_name or not a.form
            for a, b in zip(first, second, strict=True)
        )
        or any(t.lexicon is not lexicon for t in copies if not t.numeric)
        or any(t.hard_break for t in copies[:-1])
        or not _near(first[0], first[-1], second[0], second[-1])
    ):
        return False
    keys = [t.key for t in first]
    # "very very", "that that", spelled letters, "one one two" and digits are ordinary speech.
    if all(
        t.form in lexicon.allowed_repeats
        or t.numeric
        or (len(t.key) == 1 and t.key not in lexicon.function_words)
        for t in first
    ):
        return False
    if keys[-1] not in lexicon.dangling_words:
        # One clause can end with the phrase and the next one begin with it.
        if _subordinate(tokens, order, start):
            return False  # "Whatever it is, it is fine", "What he was was a teacher".
        if (
            size == 1
            and start > 0
            and tokens[order[start - 1]].key not in lexicon.function_words
            and not _boundary(tokens, marks, order[start], lexicon.pause_us)
        ):
            return False  # "I told you you were right", "He walked in in a hurry".
    linked = size > 1 and all(k in lexicon.link_words for k in keys)  # "on and on and on"
    if not linked and (
        all(k in lexicon.function_words for k in keys)
        or any(k in lexicon.function_words and k not in lexicon.link_words for k in keys)
    ):
        return True
    # Content words, alone or with one joining word, often meet across a clause: "over and over and
    # over", "next to publish to publish it". They need a written break between the copies.
    return first[-1].soft_break


def _mark_repetitions(tokens: Sequence[_Token], marks: _Marks) -> None:
    order = _open(marks)
    position = 0
    while position < len(order):
        for size in range(MAX_NGRAM, 0, -1):
            if not _repeats(tokens, marks, order, position, size):
                continue
            indexes = order[position : position + size]
            last = tokens[indexes[-1]]
            # A clause hardly ever ends with such a phrase ("the", "it's"), so it is a stutter.
            strong = last.lexicon is not None and last.key in last.lexicon.dangling_words
            _mark(marks, tokens, indexes, "repetition", 0.9 if strong else 0.6)
            position += size
            break
        else:
            position += 1


def _resumes(tokens: Sequence[_Token], order: Sequence[int], position: int, stranded: str) -> bool:
    """Whether the clause at `position` soon says `stranded` again: "I want to, I need to go"."""
    for index in order[position : position + MAX_LEAD + 1]:
        if tokens[index].form == stranded:
            return True
        if _breaks(tokens[index]):
            return False
    return False


def _abandoned(
    tokens: Sequence[_Token], marks: _Marks, order: Sequence[int], position: int, lexicon: Lexicon
) -> bool:
    """Whether the clause before `position` stops where a complete clause does not."""
    last = tokens[order[position - 1]]
    if last.form in lexicon.unfinished_words:
        return not last.letter_name  # "We chose plan A, we liked it".
    if last.key in lexicon.strandable_words:
        return _resumes(tokens, order, position, last.form)
    if last.key not in lexicon.subject_adverbs:
        return False
    # "So you really, you can", but not "I like it really, it is good", where "it" is the object.
    return tokens[order[position - 2]].form == tokens[order[position]].form and (
        position == 2
        or tokens[order[position - 3]].key in lexicon.joining_words
        or _boundary(tokens, marks, order[position - 2], lexicon.pause_us)
    )


def _mark_restarts(tokens: Sequence[_Token], marks: _Marks) -> None:
    """An unfinished clause that begins again with its first word: "We want the, we want it".

    A subordinate clause is never an attempt: "If you want to, you can".
    """
    order = _open(marks)
    for position in range(2, len(order)):
        restart, last = tokens[order[position]], tokens[order[position - 1]]
        lexicon = restart.lexicon
        if (
            lexicon is None
            or restart.key not in lexicon.restart_anchors
            or not _abandoned(tokens, marks, order, position, lexicon)
            or _subordinate(tokens, order, position - 1)
            or last.hard_break
            or not (
                last.soft_break
                or marks.owner[order[position] - 1]
                or restart.start_us - last.end_us >= lexicon.pause_us
            )
        ):
            continue
        for lead in range(2, min(MAX_LEAD + 1, position) + 1):
            attempt = order[position - lead : position]
            first = tokens[attempt[0]]
            if any(marks.owner[i] or tokens[i].hard_break for i in attempt):
                break
            if first.form == restart.form:
                if _near(first, last, restart, restart):
                    _mark(marks, tokens, attempt, "restart", 0.6)
                break


def detect_disfluencies(
    words: Sequence[Word],
    language: str,
    lexicons: Sequence[Lexicon],
    language_segments: Sequence[LanguageSegment] = (),
) -> tuple[DisfluencySpan, ...]:
    """Marks in time order. Linear in the number of words; every inner window is a constant.

    Unambiguous sounds are found first and are then invisible to the other rules, so "the um the"
    is a repetition around a filler. Words that are only sometimes fillers are judged last.
    """
    if len(words) > MAX_WORDS:
        raise ValueError("Transcript exceeds the disfluency word limit")
    tokens = _tokens(words, language, language_segments, lexicons)
    marks = _Marks([None] * len(tokens))
    _mark_fillers(tokens, marks, always=True)
    _mark_cut_offs(tokens, marks)
    _mark_repetitions(tokens, marks)
    _mark_restarts(tokens, marks)
    _mark_fillers(tokens, marks, always=False)
    return tuple(sorted(marks.spans, key=lambda span: span.start_us))
