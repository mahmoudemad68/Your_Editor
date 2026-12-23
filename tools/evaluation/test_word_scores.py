"""Synthetic words only; nothing here is a dataset label."""

import random
import unittest

from word_scores import matches, score, tokens, word_error


def word(text, start, end):
    return {"text": text, "startUs": str(start), "endUs": str(end)}


class WordScoreTests(unittest.TestCase):
    def test_exact_match_has_zero_error(self):
        words = [word("Hello,", 0, 10), word("world", 10, 30)]
        result = score({"gold": words, "predictions": words})
        self.assertEqual(result["wer"], 0)
        self.assertEqual(result["matchedWords"], 2)
        self.assertEqual(result["startErrorsUs"], [0, 0])

    def test_timing_uses_matched_tokens_only(self):
        gold = [word("one", 0, 10), word("two", 20, 30), word("three", 40, 50)]
        predicted = [
            word("one", 3, 9),
            word("TOO", 900, 910),
            word("Three.", 1000, 1050),
        ]
        result = score({"gold": gold, "predictions": predicted})
        self.assertEqual(result["substitutions"], 1)
        self.assertEqual(result["startErrorsUs"], [3, 960])
        self.assertEqual(result["endErrorsUs"], [1, 1000])

    def test_microseconds_stay_exact_beyond_float_precision(self):
        large = 9007199254740993
        result = score(
            {
                "gold": [word("a", large, large + 5)],
                "predictions": [word("a", large + 1, large + 5)],
            }
        )
        self.assertEqual(result["startErrorsUs"], [1])

    def test_no_reference_is_not_a_perfect_score(self):
        result = score({"gold": [], "predictions": [word("extra", 0, 1)]})
        self.assertIsNone(result["wer"])
        self.assertEqual(result["insertions"], 1)

    def test_arabic_marks_are_normalized_but_letters_are_not_folded(self):
        result = score(
            {
                "gold": [word("مرحباً،", 0, 1), word("أهلا", 1, 2)],
                "predictions": [word("مرحبا", 0, 1), word("اهلا", 1, 2)],
            }
        )
        self.assertEqual(result["matchedWords"], 1)
        self.assertEqual(result["substitutions"], 1)

    def test_a_split_word_lends_its_times_to_each_token(self):
        self.assertEqual(
            tokens([word("well-known", 5, 9)]), [("well", 5, 9), ("known", 5, 9)]
        )

    def test_alignment_agrees_with_the_worker_scorer(self):
        generator = random.Random(320)
        for _ in range(500):
            gold, predicted = (
                [
                    word(generator.choice("abc"), i, i + 1)
                    for i in range(generator.randrange(8))
                ]
                for _ in range(2)
            )
            _, errors = matches(tokens(gold), tokens(predicted))
            counts = word_error(
                " ".join(w["text"] for w in gold),
                " ".join(w["text"] for w in predicted),
            )
            self.assertEqual(
                errors,
                [counts["substitutions"], counts["deletions"], counts["insertions"]],
            )


if __name__ == "__main__":
    unittest.main()
