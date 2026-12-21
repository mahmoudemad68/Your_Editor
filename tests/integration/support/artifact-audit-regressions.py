"""Exercise the artifact publication audit with synthetic evidence."""

import base64
import codecs
import io
import json
import random
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "tools/test/audit-artifacts.py"
REPORT_PREFIX = "Artifact credential audit failed: "
KNOWN = "only-a-fake-audit-canary +/?!"
USERINFO = "fake-audit-role:fake-audit-pass"
URI = "postgres" + "://" + USERINFO + "@fixture.invalid/db"


def archive(name, body):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, body)
    return output.getvalue()


def escape_json_string(text):
    return "".join(f"\\u{ord(char):04x}" for char in text)


def carriers(text):
    payload = text.encode()
    escaped = ('{"message":"' + escape_json_string(text) + '"}').encode()
    return {
        "plain.log": payload,
        "escaped.json": escaped,
        "le.txt": codecs.BOM_UTF16_LE + text.encode("utf-16-le"),
        "be.txt": codecs.BOM_UTF16_BE + text.encode("utf-16-be"),
        "le-no-bom.txt": text.encode("utf-16-le"),
        "be-no-bom.txt": text.encode("utf-16-be"),
        "trace.zip": archive("resource.txt", payload),
        "encoded.json": json.dumps(
            {"body": base64.b64encode(b"leading context\n" + payload).decode()}
        ).encode(),
        "mixed.mp4": b"\xff\x83\x00 " + payload + b" \xfe\x00",
        "escaped-in-binary.png": b'{"message":\xff"'
        + escape_json_string(text).encode()
        + b'"}',
        "escaped-next-to-noise.png": (
            b'{"label":"\\u00\xff61","message":"'
            + escape_json_string(text).encode()
            + b'"}'
        ),
    }


def run_audit(script, name, payload, secrets=()):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        artifacts = root / "public"
        artifacts.mkdir()
        (artifacts / name).write_bytes(payload)
        secret_file = root / "secrets.json"
        secret_file.write_text(json.dumps(list(secrets)), encoding="utf-8")
        return subprocess.run(
            [
                sys.executable,
                "-I",
                str(script),
                str(artifacts),
                "--secret-file",
                str(secret_file),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )


def report_from(result):
    for line in result.stderr.splitlines():
        _, sep, report = line.partition(REPORT_PREFIX)
        if sep:
            return json.loads(report)
    raise AssertionError("Missing redacted audit report")


class ArtifactAuditRegression(unittest.TestCase):
    def assert_blocked(self, name, payload, secrets=(), redacted=()):
        result = run_audit(SCRIPT, name, payload, secrets)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        for value in (*secrets, *redacted):
            self.assertNotIn(value, result.stderr)
        return report_from(result)

    def test_known_secret_carriers(self):
        for name, payload in carriers(KNOWN).items():
            with self.subTest(name=name):
                report = self.assert_blocked(name, payload, (KNOWN,))
                self.assertGreater(report["secret"], 0)
                self.assertEqual(report["db_credentials"], 0)
                self.assertEqual(
                    {finding["detector"] for finding in report["findings"]},
                    {"known_secret"},
                )
                if name == "encoded.json":
                    self.assertIn(
                        "base64_raw_bytes",
                        {finding["scanPath"] for finding in report["findings"]},
                    )

    def test_raw_known_secret_in_utf16_binary_without_bom(self):
        known = "fake-audit-café-canary"
        for encoding in ("utf-16-le", "utf-16-be"):
            with self.subTest(encoding=encoding):
                payload = b"\xff\x83\x00 " + known.encode(encoding) + b" \xfe\x00"
                report = self.assert_blocked("capture.webm", payload, (known,))
                self.assertGreater(report["secret"], 0)
                self.assertEqual(
                    report["findings"],
                    [
                        {
                            "detector": "known_secret",
                            "scanPath": "raw_bytes",
                            "artifactClass": ".webm",
                            "count": 1,
                        }
                    ],
                )

    def test_independent_generic_credential_carriers(self):
        for name, payload in carriers(URI).items():
            with self.subTest(name=name):
                report = self.assert_blocked(name, payload, redacted=(URI, USERINFO))
                self.assertGreater(report["db_credentials"], 0)
                self.assertEqual(
                    {finding["detector"] for finding in report["findings"]},
                    {"url_userinfo"},
                )

    def test_unicode_and_percent_encoded_userinfo(self):
        userinfo = "محرر:كلمة-وهمية"
        for candidate in (userinfo, quote(userinfo, safe="")):
            with self.subTest(encoded=candidate != userinfo):
                uri = "postgres" + "://" + candidate + "@fixture.invalid"
                report = self.assert_blocked(
                    "unicode.log", uri.encode(), redacted=(uri, candidate, userinfo)
                )
                self.assertGreater(report["db_credentials"], 0)
                self.assertIn(
                    "unicode_normalized",
                    {finding["scanPath"] for finding in report["findings"]},
                )

    def test_binary_projection_only_finding_is_located_by_counts(self):
        # None of these bytes form a URL before dropping bytes in the scheme.
        raw = b"\x89PNG\r\n\x1a\nmo\xffck:\xfe//recording@frame/"
        report = self.assert_blocked("capture.PNG", raw, redacted=("recording@frame",))
        self.assertEqual(report["secret"], 1)
        self.assertEqual(report["db_credentials"], 1)
        self.assertEqual(
            report["findings"],
            [
                {
                    "detector": "url_userinfo",
                    "scanPath": "ascii_projection",
                    "artifactClass": ".png",
                    "count": 1,
                }
            ],
        )

    def test_seeded_webm_documents_known_projection_false_positive(self):
        # QA-FUQF5C-1: once projection preserves byte contiguity, expect exit 0.
        payload = random.Random(1510).randbytes(200_000)
        report = self.assert_blocked("video.webm", payload)
        self.assertEqual(report["secret"], 1)
        self.assertEqual(report["db_credentials"], 1)
        self.assertEqual(
            report["findings"],
            [
                {
                    "detector": "url_userinfo",
                    "scanPath": "ascii_projection",
                    "artifactClass": ".webm",
                    "count": 1,
                }
            ],
        )

    def test_genuine_url_is_detected_alongside_projection_noise(self):
        binary = b"\x83mo\xffck:\xfe//recording@frame/\n" + URI.encode() + b"\xfe"
        report = self.assert_blocked("capture.mp4", binary, redacted=(URI, USERINFO))
        self.assertGreater(report["db_credentials"], 1)
        self.assertIn(
            {
                "detector": "url_userinfo",
                "scanPath": "unicode_normalized",
                "artifactClass": ".mp4",
                "count": 1,
            },
            report["findings"],
        )

    def test_projection_findings_distinguish_structured_decoding(self):
        raw = b'{"message":"mo\xffck:\xfe//recording@frame/"}'
        report = self.assert_blocked("capture.json", raw, redacted=("recording@frame",))
        self.assertEqual(report["db_credentials"], 1)
        self.assertEqual(
            {finding["scanPath"] for finding in report["findings"]},
            {"structured_ascii_projection"},
        )
        mixed_payload = carriers(URI)["escaped-next-to-noise.png"]
        report = self.assert_blocked(
            "capture.png", mixed_payload, redacted=(URI, USERINFO)
        )
        self.assertEqual(report["db_credentials"], 1)
        self.assertEqual(
            {finding["scanPath"] for finding in report["findings"]},
            {"structured_ascii_projection"},
        )

    def test_diagnostics_use_fixed_labels_for_artifact_names_and_detectors(self):
        private_suffix = "fake-audit-private-suffix"
        binary = b"\xff" + KNOWN.encode() + b"\x00"
        report = self.assert_blocked(
            "capture." + private_suffix, binary, (KNOWN,), (private_suffix,)
        )
        self.assertIn(
            {
                "detector": "known_secret",
                "scanPath": "raw_bytes",
                "artifactClass": "other",
                "count": 1,
            },
            report["findings"],
        )
        report = self.assert_blocked(
            "trace.zip",
            archive("plain.log", URI.encode()),
            redacted=(URI, USERINFO, "plain.log"),
        )
        self.assertEqual(
            {finding["artifactClass"] for finding in report["findings"]}, {".log"}
        )
        private_key = "secret-fake-audit-field"
        payload = json.dumps({private_key: "fake-audit-field-value"}).encode()
        report = self.assert_blocked(
            "capture.json", payload, redacted=(private_key, "fake-audit-field-value")
        )
        self.assertEqual(
            {finding["scanPath"] for finding in report["findings"]},
            {"structured_ascii_projection", "structured_unicode_normalized"},
        )
        self.assertEqual(
            {finding["detector"] for finding in report["findings"]},
            {"structured_field"},
        )
        self.assertEqual(
            sum(finding["count"] for finding in report["findings"]), report["secret"]
        )

    def test_clean_evidence_passes(self):
        result = run_audit(SCRIPT, "services.log", b"status=503 stage=upload")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stderr, "")
        prefix, _, raw_report = result.stdout.partition(" ")
        self.assertEqual(prefix, "ACTUAL_ARTIFACT_SECRET_AUDIT")
        report = json.loads(raw_report)
        self.assertEqual(report["servicesLogFilesAudited"], 1)
        self.assertEqual(report["findings"], [])

    def test_scan_error_is_redacted_and_blocks_publication(self):
        member = "fake-audit-private-member.txt"
        # A corrupted stored member makes zipfile include its name in the exception.
        contents = b"some synthetic bytes"
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as z:
            z.writestr(member, contents)
        raw = output.getvalue().replace(contents, b"x" * len(contents))
        result = run_audit(SCRIPT, "trace.zip", raw)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(
            result.stderr.strip(), "Artifact credential audit could not complete"
        )

    def test_scan_limits_fail_closed(self):
        nested = b"synthetic contents"
        for _ in range(4):
            nested = archive("nested.zip", nested)
        cases = (
            (
                "nesting.json",
                b"[" * 34 + b"0" + b"]" * 34,
                "audit nesting exceeds safe limit",
            ),
            ("nesting.zip", nested, "archive nesting exceeds safe limit"),
            (
                "budget.zip",
                archive("large.txt", b"x" * (64 * 1024 * 1024 + 1)),
                "expanded-byte budget exceeded",
            ),
        )
        for name, payload, expected in cases:
            with self.subTest(name=name):
                result = run_audit(SCRIPT, name, payload)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(expected, result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
