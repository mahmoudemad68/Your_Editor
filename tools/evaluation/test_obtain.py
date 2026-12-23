"""Selection and rate-limit handling. No network."""

import contextlib
import email.message
import io
import unittest
import urllib.error

from obtain import open_politely, retry_delay, selected


class Opener:
    def __init__(self, *replies):
        self.replies = list(replies)

    def open(self, _request, timeout):
        reply = self.replies.pop(0)
        if isinstance(reply, int):
            raise urllib.error.HTTPError(
                "https://upload.wikimedia.org/x",
                reply,
                "",
                email.message.Message(),
                None,
            )
        return reply


def attempt(*replies):
    waits, opener = [], Opener(*replies)
    with contextlib.redirect_stderr(io.StringIO()):
        try:
            result = open_politely(opener, None, sleep=waits.append)
        except urllib.error.HTTPError as error:
            result = error.code
    return result, waits


class ObtainTests(unittest.TestCase):
    def test_every_source_is_selected_by_default(self):
        sources = [{"id": "one"}, {"id": "two"}]
        self.assertEqual(selected(sources, None), sources)
        self.assertEqual(selected(sources, ["two"]), [{"id": "two"}])

    def test_unknown_source_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "Unknown source ID: three"):
            selected([{"id": "one"}], ["one", "three"])

    def test_delay_honours_the_server_and_ignores_garbage(self):
        self.assertEqual(retry_delay("120", 1), 120)
        self.assertEqual(retry_delay("1", 2), 60)
        for header in (None, "", "-5", "soon", "9" * 40):
            self.assertEqual(retry_delay(header, 1), 30)

    def test_rate_limit_waits_and_then_succeeds(self):
        self.assertEqual(attempt(429, 503, "video"), ("video", [30, 60]))

    def test_rate_limit_gives_up_after_four_attempts(self):
        self.assertEqual(attempt(429, 429, 429, 429), (429, [30, 60, 90]))

    def test_missing_file_is_not_retried(self):
        self.assertEqual(attempt(404), (404, []))


if __name__ == "__main__":
    unittest.main()
