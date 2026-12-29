"""US-203: marks are whole-word, disjoint, deterministic and conservative on ambiguous words.

All transcripts here are synthetic. Precision on real speech is in test_disfluency_labels.py.
"""

from __future__ import annotations

import hashlib
import json
import random
import time
from pathlib import Path

import pytest
from pydantic import ValidationError

from editagent_ai_worker.domain.analysis.disfluency import (
    MAX_WORDS,
    DisfluencySpan,
    detect_disfluencies,
    normalize,
    spelling,
)
from editagent_ai_worker.domain.analysis.language_evidence import LanguageSegment
from editagent_ai_worker.domain.analysis.transcription import Transcript, Word
from editagent_ai_worker.infrastructure import disfluency_lexicons
from editagent_ai_worker.infrastructure.disfluency_lexicons import load_lexicons, parse_lexicon
from editagent_ai_worker.infrastructure.transcript_schema import to_document

WORD_US = 200_000
PAUSE_US = 700_000


def spoken(text: str, start_us: int = 0) -> tuple[Word, ...]:
    """Contiguous words; "|" is a pause that the recognizer did not write as punctuation."""
    words = []
    now = start_us
    for item in text.split():
        if item == "|":
            now += PAUSE_US
            continue
        words.append(Word(f" {item}", now, now + WORD_US, 0.9))
        now += WORD_US
    return tuple(words)


def marks(text: str, language: str = "en") -> list[tuple[str, str]]:
    words = spoken(text)
    return [
        (span.type, " ".join(w.text.strip() for w in covered(words, span)))
        for span in detect_disfluencies(words, language, load_lexicons())
    ]


def covered(words: tuple[Word, ...], span: DisfluencySpan) -> list[Word]:
    return [w for w in words if span.start_us <= w.start_us and w.end_us <= span.end_us]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("we um start", [("filler", "um")]),
        ("we ummm, start Uh now", [("filler", "ummm,"), ("filler", "Uh")]),
        ("it is, you know, a page", [("filler", "you know,")]),
        ("| like | a page", [("filler", "like")]),
        ("it's, like, a page", [("filler", "like,")]),
        ("So, we start", [("filler", "So,")]),
        ("So the the page", [("repetition", "the")]),
        ("the the page", [("repetition", "the")]),
        ("the the the page", [("repetition", "the"), ("repetition", "the")]),
        ("I think I think we start", [("repetition", "I think")]),
        ("the um the page", [("repetition", "the"), ("filler", "um")]),
        (
            "I um think I think so",
            [("repetition", "I"), ("filler", "um"), ("repetition", "think")],
        ),
        ("in in the page", [("repetition", "in")]),
        ("a reference, reference page", [("repetition", "reference,")]),
        ("Okay so we start", [("filler", "Okay so")]),
        ("I was go- I was going home", [("restart", "I was go-")]),
        ("open wiki- Wikidata now", [("restart", "wiki-")]),
        ("open wiki- uh Wikidata now", [("restart", "wiki-"), ("filler", "uh")]),
        ("I want to, I need to go", [("restart", "I want to,")]),
        ("So you really, you can take it", [("restart", "you really,")]),
        ("We just want the, we want it", [("restart", "We just want the,")]),
        # The new clause comes back to the "to" on which the first one stopped.
        ("When I was young, I wanted to, I needed to go", [("restart", "I wanted to,")]),
        ("You know, some people never try", [("filler", "You know,")]),
        ("It was, I mean, a good day", [("filler", "I mean,")]),
    ],
)
def test_english_disfluencies(text: str, expected: list[tuple[str, str]]) -> None:
    assert marks(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        # Ambiguous words in their ordinary meaning.
        "I like the page and it looks like a page",
        "so many people do so",
        "do you know, by chance, the page",
        "as you know, the page is open",
        "you know what I mean",
        "what I mean, in short, is this",
        "a kind of page",
        "works as well, of course",
        "is it okay, or not",
        "I think so, and we start",
        # Words that contain a filler, and look-alikes.
        "the umbrella is under the sum",
        "uh-huh and mm-hmm",
        "the UM campus and the ER",
        "Umm Kulthum sings",
        # Repetition that carries meaning or grammar.
        "it is very very good",
        "I know that that page is open",
        "she had had enough",
        "no, no, go on",
        "over and over and over again",
        "page to page to page",
        "one one two 5 5 5",
        "spell w w w dot",
        "We start. We start. Now",
        "copy it. Copy that",
        "vary around wikipedia wikipedia can vary",
        "next to publish to publish the edit",
        # A whole sentence is an answer.
        "Is it open? Well. It is",
        "Okay. We start",
        # Not a restart.
        "when you click, you see a page",
        "it's nice, it's good",
        "the name of the page",
        "a well- known page",
        "from here to- nowhere",
        # QA-217-1: a complete clause can end with "to" or "with".
        "If you want to, you can skip this step.",
        "If you need to, you can pause the video.",
        "If you have to, you can restart it.",
        "If I have to, I will do it again.",
        "If we want to, we can export it.",
        "If, for some reason, you want to, you can skip it.",
        "He came because he wanted to, he said.",
        "They left when they had to, they told us.",
        "The person you spoke with, you should call back.",
        "You don't have to, you can skip it.",
        "He wanted to, he said.",
        "I told you, I was right.",
        # QA-217-3: a verb, not a filler.
        "Like, share and subscribe.",
        "If you enjoyed it, like, share and subscribe.",
        "Please, like, comment and subscribe.",
        "Like, comment, subscribe.",
        "Watch, like, and share.",
        "You know Ahmed, right?",
        "You know a lot about cooking.",
        "You know some people never try.",
        "Do people you know, love and trust use it?",
        "Everyone you know, uses it.",
        "If you know, you know.",
        "We are serious. I mean business.",
        "I mean everything I say.",
        # QA-217-3: one clause ends and the next begins with the same words.
        "Whatever it is, it is fine.",
        "Whatever it is it is fine.",
        "Wherever you are, you are welcome here.",
        "Whoever you are, you are loved.",
        "If you can, you can stop here.",
        "If they do, they do.",
        "What we do we do well.",
        "What he was was a teacher.",
        "What it does does not matter.",
        "I told you you were right.",
        "I will tell you you need this.",
        "He walked in in a hurry.",
        "The page you log on on Monday.",
        "Those that are are fine.",
        "On and on and on it goes.",
    ],
)
def test_ordinary_english_is_not_marked(text: str) -> None:
    assert marks(text) == []


@pytest.mark.parametrize(
    ("text", "confidence"),
    [
        # No clause ends with these words, so a second copy has no other reading.
        ("the the page", 0.9),
        ("it's it's a page", 0.9),
        ("I I think so", 0.9),
        ("because the the page is open", 0.9),
        ("في في المدرسة", 0.9),
        # A clause can end after the first copy, so this can also be ordinary speech.
        ("The price it has it has for a reason", 0.6),
        ("The ones we have have expired", 0.6),
        ("Turn it on on the left", 0.6),
        ("I know, I know", 0.6),
        ("it was it was nice", 0.6),
        ("هذا هذا البيت", 0.6),
    ],
)
def test_only_a_phrase_that_cannot_end_a_clause_is_a_strong_repetition(
    text: str, confidence: float
) -> None:
    language = "en" if text.isascii() else "ar"
    (span,) = detect_disfluencies(spoken(text), language, load_lexicons())
    assert (span.type, span.confidence) == ("repetition", confidence)


def test_a_hyphenated_word_in_two_pieces_is_never_split() -> None:
    for pieces in ([" uh", "-huh"], [" so", "-called"], [" um", "-hum"], [" the", "-the"]):
        words = tuple(
            Word(text, i * WORD_US, (i + 1) * WORD_US, 0.9)
            for i, text in enumerate([*pieces, " page"])
        )
        assert detect_disfluencies(words, "en", load_lexicons()) == ()
    words = tuple(
        Word(text, i * WORD_US, (i + 1) * WORD_US, 0.9)
        for i, text in enumerate([" the", " pre", "-session", " the", " pre", "-session", " now"])
    )
    (span,) = detect_disfluencies(words, "en", load_lexicons())
    assert (span.type, span.start_us, span.end_us) == ("repetition", 0, 3 * WORD_US)


def test_distance_decides_whether_a_copy_is_a_repetition() -> None:
    first = spoken("the")
    for gap, expected in ((2_900_000, 1), (3_100_000, 0)):
        words = first + spoken("the page", WORD_US + gap)
        assert len(detect_disfluencies(words, "en", load_lexicons())) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("انا اممم رايح", [("filler", "اممم")]),
        ("انا امـــمم رايح", [("filler", "امـــمم")]),  # Tatweel.
        ("هو، يعني، رايح", [("filler", "يعني،")]),
        ("هو، يَعْنِي، رايح", [("filler", "يَعْنِي،")]),  # Vowel signs.
        ("هو، ‏يعنى‏، رايح", [("filler", "‏يعنى‏،")]),  # Alef maqsura, RLM.
        ("أنا أنا رايح", [("repetition", "أنا")]),
        ("انا انا رايح", [("repetition", "انا")]),
        ("رحت على على البيت", [("repetition", "على")]),
        ("يا يا محمد", [("repetition", "يا")]),  # A doubled vocative is always a stutter.
        ("في المدرسة، في المدرسه الكبيرة", [("repetition", "في المدرسة،")]),
        ("كانت فتحين كانت فتحين طلبات", [("repetition", "كانت فتحين")]),
        ("مدر- مدرسة كبيرة", [("restart", "مدر-")]),
        ("انا رايح في، انا جاي", [("restart", "انا رايح في،")]),
    ],
)
def test_arabic_disfluencies(text: str, expected: list[tuple[str, str]]) -> None:
    assert marks(text, "ar") == expected


@pytest.mark.parametrize(
    "text",
    [
        "ده يعني ايه",  # "What does this mean?"
        "هذا يعني، باختصار، نعم",
        "يعني أن الصفحة مفتوحة",
        "يا جماعة تعالوا",  # Vocative.
        "يا محمد، تعال",
        "كأس أمم أفريقيا",  # "Nations", not a hum.
        "الأمم المتحدة",
        "هو طيب، والله",
        "هم في البيت",
        "جميل جدا جدا",
        "شوية شوية",
        "واحد واحد اثنين",
        # QA-217-1: لو, اذا, لما and similar words open a subordinate clause.
        "لو انت عايز من، انت تقدر",
        "إذا أنت رايح مع، أنت تقدر",
        "انا عايز اتنين بس، انا مستعجل",  # "Only two."
        # QA-217-2: different words that differ only in alef maqsura or hamza.
        "جلس علي على الكرسي",
        "سلم علي على محمد",
        "رد علي علي بسرعة",
        "هو علي مدر- على مدرسة",
        "كما أن إن شاء الله سنذهب",
        "إن أن",
        # The same rule refuses this pair, although أنا and انا are one word. See the contract.
        "أنا انا رايح",
        # QA-217-2: doubles that are grammar.
        "الموضوع هو هو",
        "القصة هي هي لم تتغير",
        "القصة هى هى",
        "الناس هم هم",
        "أفضل من من يعمل",
        "أكثر من من سبقه",
        "هذا ما ما فهمته",
        "قال ان ان شاء الله نسافر",
        "أوي أوي",
    ],
)
def test_ordinary_arabic_is_not_marked(text: str) -> None:
    assert marks(text, "ar") == []


# QA-217R1-1: the clause before a joining word is complete, however the speaker hesitates after it.
JOINED = [
    # The reviewer's sentences.
    "I opened the file and | I saved it.",
    "I went home but uh I came back.",
    "You click save or | you press the key.",
    "It works because | it is simple.",
    "It works because, it is simple.",
    "I went home because um I was tired.",
    "I went home because, um, I was tired.",
    "I do not know if | I can come.",
    "I am not sure if | I can come.",
    "I like it because | I use it every day.",
    "We chose this one because | we needed more space.",
    "You need it because | you will edit video.",
    "I went home and um I slept.",
    "We tried it and um we liked it.",
    "You can export it or uh you can share it.",
    "She left and hmm she came back.",
    "We finished the first part and, we moved on.",
    "I tried it but | I failed.",
    "It was good, but, it was slow.",
    "I like it, but | I prefer the other one.",
    "You open the menu and | you click save.",
    "She came in and | she sat down.",
    "They won because | they trained.",
    "انا جيت عشان | انا عايز اشوفك",
    "انا جيت عشان اممم انا عايز اشوفك",
    "انا مبسوط لان | انا نجحت",
    "انا مبسوط لأن اممم انا نجحت",
    "هو اتأخر لانه | هو كان مشغول",
    "احنا اتأخرنا لان، احنا كنا في الشغل",
    "انا مش عارف لو | انا هاجي",
    "انا مش عارف اذا | انا هاجي",
    "انا فتحت الملف و | انا حفظته",
    "هو جه و، هو قعد",
    # The implementer's: other joining words, subjects and hesitations.
    "They were late so | they took a taxi.",
    "We can stop here or, um, we can go on.",
    "He called me and uh, he said yes.",
    "I will tell you when | I know more.",
    "She smiled, and then, she left.",
    "It is cheap, and | it's fast.",
    "It's cheap and | it's fast.",
    "I said that | I would help.",
    "I hope that um I pass.",
    "You save it so that | you can open it later.",
    "They told us that, they were sorry.",
    "He stayed until | he was sure.",
    "We waited although | we were tired.",
    "I'm happy and uh I'm grateful.",
    "There's a menu and | there's a button.",
    "This is new, but uh this is stable.",
    "I left because, uh, | I had a call.",
    "انا رحت البيت و اممم انا نمت",
    "انا رحت البيت بس | انا رجعت",
    "انا رحت البيت بس اممم انا رجعت",
    "هو تعب لكن، هو كمل",
    "هي مشيت او | هي نامت",
    "احنا بنذاكر علشان، احنا عندنا امتحان",
    "انت هتتعب لو اممم انت سهرت",
    "أنا سعيد لأن، أنا نجحت",
    "أنا لا أعرف إذا | أنا قادر",
    "هي زعلت لانها | هي تعبانة",
    "انا جيت عشان يعني، انا عايز اشوفك",
    "انا قاعد في البيت ف | انا فاضي",
    # "That", "whether" and "the one that" join in the same way in Arabic.
    "انا عارف ان | انا غلطان",
    "أنا أعرف أن، أنا مخطئ",
    "هو قال إن اممم هو جاي",
    "انا مش عارف هل | انا صح",
    "انا عايز اللي | انا شفته امبارح",
    "هو ده اللي، هو عايزه",
]


@pytest.mark.parametrize("text", JOINED)
def test_a_clause_that_ends_in_a_joining_word_is_not_abandoned(text: str) -> None:
    language = "en" if text.isascii() else "ar"
    # The hesitation itself may be marked, the clause never.
    assert {kind for kind, _ in marks(text, language)} <= {"filler"}


@pytest.mark.parametrize("language", ["en", "ar"])
def test_no_joining_word_makes_a_restart(language: str) -> None:
    (lexicon,) = [x for x in load_lexicons() if x.language == language]
    clauses, sounds = {
        "en": (("I went home", "I stayed"), ("um", "uh,")),
        "ar": (("انا رحت البيت", "انا نمت"), ("اممم", "ااا،")),
    }[language]
    breaks = ("{} |", "{},", "{}،", "{}...", *(f"{{}} {s}" for s in sounds), f"{{}}, {sounds[0]} |")
    assert len(lexicon.joining_words) >= 10
    for word in sorted(lexicon.joining_words | lexicon.subordinators):
        if word in lexicon.unfinished_words | lexicon.strandable_words:
            continue
        for pattern in breaks:
            text = f"{clauses[0]} {pattern.format(word)} {clauses[1]}"
            assert "restart" not in {kind for kind, _ in marks(text, language)}, text


@pytest.mark.parametrize(
    "text",
    [
        # QA-217R1-3: these words open a subordinate clause too.
        "In case you want to, you can go to settings.",
        "As long as you want to, you can come to us.",
        "Even if you don't want to, you have to.",
        "It is saved so that if you need to, you can go back to it.",
        "Now that you have to, you have to do it.",
        "The next time you need to, you just go to settings.",
        "Every time I try to, I fail to save.",
        "The moment you want to, you can go to settings.",
        "Provided you want to, you can switch to dark mode.",
        "Anything you want to, you can add to it.",
        "The person that you spoke with, you should meet with.",
        "No matter who you work with, you agree with me.",
        "في حالة انت خارج من، انت لازم تقفل",
        "طالما انت شغال على، انت كويس",
        "قبل ما انت تطلع من، انت لازم تقفل",
        "بعد ما احنا نخلص من، احنا نمشي",
        "كل ما انت تروح على، انت تتأخر",
        "إن كنت أنت مع، أنت معنا",
        "متى أنت ذاهب إلى، أنت تعرف",
        # Other words that can be the last one of a complete clause.
        "It is good, really, it works.",
        "He is fine, really, he is fine.",
        "We are ready, just | we need a minute.",
        "I don't know really, I was young.",
        "I like it really, it is good.",
        "I told you really, you were right.",
        "I don't wanna, I have to work.",
        "We're not gonna, we're tired.",
        "They came and so did we, they stayed.",
        "She is taller than I, she is older.",
        "We chose plan A, we liked it.",
        "I took vitamin A, I felt better.",
        "Vitamin A, a vitamin you need.",  # From QA-217R1-2.
        "انا قابلت علي، انا كنت مبسوط",  # The name, not "on".
    ],
)
def test_other_complete_clauses_are_not_abandoned(text: str) -> None:
    assert marks(text, "en" if text.isascii() else "ar") == []


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("I was going to, I want to say", "I was going to,"),
        ("I was looking for the | I need a page", "I was looking for the"),
        ("We need a, we want one", "We need a,"),
        ("It's a, it's an open page", "It's a,"),
        ("I left my, I lost it", "I left my,"),
        ("I left and I want the, I need it", "I want the,"),
        ("But you really, you can take it", "you really,"),
        ("I just | I can not do it", "I just"),
        ("I think it's um I like it", "I think it's"),
        ("انا رايح على | انا جاي", "انا رايح على"),
        ("أنا ذاهب إلى، أنا قادم", "أنا ذاهب إلى،"),
        ("هو جاي من اممم هو مشغول", "هو جاي من"),
    ],
)
def test_a_real_restart_is_still_found(text: str, expected: str) -> None:
    found = marks(text, "en" if text.isascii() else "ar")
    assert [phrase for kind, phrase in found if kind == "restart"] == [expected]


def test_a_repeated_beginning_is_still_found() -> None:
    assert marks("I think we— we should go") == [("repetition", "we—")]
    assert marks("I left because because I was tired") == [("repetition", "because")]
    assert marks("I left and | and I slept") == [("repetition", "and")]
    assert marks("We saw a A page") == []  # A name after an article is not a second article.


def test_a_lexicon_applies_only_to_its_own_language() -> None:
    words = spoken("wir gehen um den Block")
    lexicons = load_lexicons()
    assert detect_disfluencies(words, "de", lexicons) == ()
    # Code switching: a local observation adds a language for the words in its own context.
    mixed = spoken("انا رايح um البيت um")
    english = LanguageSegment(400_000, 600_000, "small", "mixed", ("ar", "en"))
    found = detect_disfluencies(mixed, "ar", lexicons, (english,))
    assert [(s.start_us, s.end_us) for s in found] == [(400_000, 600_000)]


@pytest.mark.parametrize(
    ("status", "observed", "expected"),
    [
        ("dominant", ("de",), 0),  # QA-217-4: the English list is not for German speech.
        ("mixed", ("de", "pt"), 0),
        ("mixed", ("de", "en"), 1),
        ("dominant", ("en",), 1),
        ("unknown", (), 1),  # Nothing was observed: the document's language stands.
    ],
)
def test_speech_observed_without_a_lexicon_does_not_get_the_documents(
    status: str, observed: tuple[str, ...], expected: int
) -> None:
    words = spoken("wir gehen um den Block")
    segment = LanguageSegment(0, 1_000_000, "small", status, observed)
    assert len(detect_disfluencies(words, "en", load_lexicons(), (segment,))) == expected


def test_normalization_only_removes_what_does_not_change_the_word() -> None:
    assert normalize(" «آلمَدرسـةُ»، ") == "المدرسه"
    # Lookup unifies hamza and alef maqsura; the test for "the same word" does not.
    assert normalize("علي") == normalize("على") and spelling("علي") != spelling("على")
    assert spelling(" «المَدرسـةُ»، ") == "المدرسه"
    assert normalize("Don’t!") == "don't"
    assert normalize("café") == normalize("café") != "cafe"
    assert normalize(" uh-huh.") == "uh-huh"
    assert normalize("...") == ""


VOCABULARY = (
    "um uh, like, like so So, you know you know, the the, I I'm I want to, wiki- Wikidata "
    "very if what like, share . page page. 5 5, W go- going um, ... — okay, that — "
    "يعني يعني، انا أنا في في، اممم يا كانت، مدر- مدرسة جدا طيب، ! ؟"
).split()


def random_words(generator: random.Random, count: int) -> tuple[Word, ...]:
    words = []
    now = generator.randrange(2_000_000)
    for _ in range(count):
        now += generator.choice([0, 0, 0, 1, 299_999, 300_000, 1_000_000, 4_000_000])
        end = now + generator.randrange(1, 900_000)
        words.append(Word(generator.choice(VOCABULARY), now, end, 0.5))
        now = end
    return tuple(words)


@pytest.mark.parametrize("seed", range(150))
def test_properties_hold_on_random_transcripts(seed: int) -> None:
    generator = random.Random(seed)
    words = random_words(generator, generator.randrange(0, 120))
    language = generator.choice(["en", "ar", "fr"])
    context = LanguageSegment(0, 30_000_000, "small", "mixed", ("ar", "en"))
    before = tuple(words)
    spans = detect_disfluencies(words, language, load_lexicons(), (context,))

    assert words == before
    assert spans == detect_disfluencies(words, language, load_lexicons(), (context,))
    starts, ends = {w.start_us for w in words}, {w.end_us for w in words}
    previous = 0
    for span in spans:
        assert type(span.start_us) is int and type(span.end_us) is int
        assert span.start_us in starts and span.end_us in ends
        assert previous <= span.start_us < span.end_us  # Ordered and disjoint.
        previous = span.end_us
        assert span.type in ("filler", "repetition", "restart")
        assert 0 <= span.confidence <= 1
        inside = covered(words, span)
        # No word is cut: each one is wholly inside or wholly outside.
        assert inside == [w for w in words if w.start_us < span.end_us and span.start_us < w.end_us]
        assert inside
        if span.type == "filler":
            phrase = tuple(normalize(w.text) for w in inside)
            assert any(
                phrase == entry.words or (entry.elongated and len(phrase) == len(entry.words))
                for lexicon in load_lexicons()
                for entry in lexicon.fillers
            )
    # The contract accepts the result, and shifting the whole transcript only shifts the marks.
    document = to_document(Transcript(language, 0.5, words, (context,)))
    assert len(document["disfluencies"]["spans"]) == len(spans)
    moved = tuple(Word(w.text, w.start_us + 7, w.end_us + 7, w.confidence) for w in words)
    shifted = LanguageSegment(7, 30_000_007, "small", "mixed", ("ar", "en"))
    assert [
        (s.type, s.start_us - 7, s.end_us - 7, s.confidence)
        for s in detect_disfluencies(moved, language, load_lexicons(), (shifted,))
    ] == [(s.type, s.start_us, s.end_us, s.confidence) for s in spans]


@pytest.mark.parametrize(
    "text", ["the", "a b", "um", "go- going", "I to,", "word", "it is,", "like, a"]
)
def test_the_largest_transcript_is_bounded(text: str) -> None:
    items = text.split()
    words = tuple(
        Word(items[i % len(items)], i * 30_000, i * 30_000 + 30_000, 0.5) for i in range(MAX_WORDS)
    )
    seconds = []
    for part in (words[: MAX_WORDS // 4], words):
        started = time.process_time()
        assert len(detect_disfluencies(part, "en", load_lexicons())) <= len(part)
        seconds.append(time.process_time() - started)
    # Four times the words take about four times as long (one to four seconds in all). Quadratic
    # work would take sixteen times as long. A ratio also holds under coverage and on slow machines.
    assert seconds[1] < 9 * seconds[0]
    with pytest.raises(ValueError, match="limit"):
        detect_disfluencies((*words, words[0]), "en", load_lexicons())


def test_the_document_keeps_words_and_names_the_rules_that_marked_them() -> None:
    document = to_document(Transcript("en", 0.9, spoken("we um start")))
    assert [s["text"] for s in document["segments"]] == [" we", " um", " start"]
    assert document["disfluencies"] == {
        "detectorVersion": "us203-v2",
        "lexicons": [
            {"language": "ar", "version": "1.1.0"},
            {"language": "en", "version": "1.1.0"},
        ],
        "spans": [{"type": "filler", "startUs": "200000", "endUs": "400000", "confidence": 0.95}],
    }
    # Nothing found is stated, and is not the same as not analyzed.
    assert to_document(Transcript("en", 0.9, ()))["disfluencies"]["spans"] == []


# A changed lexicon needs a new version, here, in LEXICON_VERSIONS and in the transcript identity
# (packages/analysis-core/src/identity.ts). Otherwise stored transcripts keep the old marks.
LEXICON_SHA256 = {
    ("ar", "1.1.0"): "56af44ec94d502d61532522a479a942c253f2d5382923a5e6e3fd44d3f8304af",
    ("en", "1.1.0"): "91009f8e7349b747d0af21164c8c27bf4ef5ddd4c30ea2e890c939fea777a1e8",
}


def test_a_lexicon_version_names_one_content() -> None:
    directory = Path(disfluency_lexicons.__file__).parent / "lexicons"
    actual = {
        (path.stem, json.loads(path.read_text(encoding="utf-8"))["version"]): hashlib.sha256(
            path.read_bytes()
        ).hexdigest()
        for path in directory.iterdir()
    }
    assert actual == LEXICON_SHA256
    assert {(x.language, x.version) for x in load_lexicons()} == set(LEXICON_SHA256)


@pytest.mark.parametrize("word", ["like", "so", "you know", "i mean", "يعني", "يا", "طيب", "اه"])
def test_context_dependent_words_are_never_unconditional(word: str) -> None:
    key = tuple(normalize(part) for part in word.split())
    (entry,) = [e for x in load_lexicons() for e in x.fillers if e.words == key]
    assert not entry.always and entry.set_off != "none" and entry.confidence <= 0.7


@pytest.mark.parametrize(
    "change",
    [
        {"fillers": [{"text": "like", "class": "context", "confidence": 0.5}]},
        {
            "fillers": [
                {"text": "like", "class": "context", "confidence": 0.5, "setOff": "none"},
            ]
        },
        {"fillers": [{"text": "um", "class": "always", "confidence": 1.5}]},
        {"fillers": [{"text": "um", "class": "always", "confidence": 0.9}] * 2},
        {"fillers": [{"text": "...", "class": "always", "confidence": 0.9}]},
        {"functionWords": ["the", "?"]},
        {"unfinishedWords": ["the", "and"]},  # Also a joining word.
        {"subordinators": ["as long as"]},
        {"pauseUs": 300000},
        {"unknown": True},
    ],
)
def test_malformed_lexicons_are_refused(change: dict[str, object]) -> None:
    path = Path(disfluency_lexicons.__file__).parent / "lexicons/en.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    parse_lexicon(json.dumps(document))
    with pytest.raises((ValidationError, ValueError)):
        parse_lexicon(json.dumps({**document, **change}))
