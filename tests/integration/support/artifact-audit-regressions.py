"""Exercise the artifact publication audit with synthetic evidence."""

import base64
import codecs
import hashlib
import importlib.util
import io
import json
import random
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "tools/test/audit-artifacts.py"
REPORT_PREFIX = "Artifact credential audit failed: "
KNOWN = "only-a-fake-audit-canary +/?!"
USERINFO = "fake-audit-role:fake-audit-pass"
URI = "postgres" + "://" + USERINFO + "@fixture.invalid/db"

# No URL here until the projection drops the bytes between its characters.
PROJECTION_ONLY = b"mo\xffck:\xfe//recording@frame/"
# Its compressed random pixels form "scheme://user@" once the projection drops bytes.
NOISY_PIXEL_SEED = 147


def png_chunk(chunk_type, payload):
    return (
        struct.pack(">I", len(payload))
        + chunk_type
        + payload
        + struct.pack(">I", zlib.crc32(chunk_type + payload))
    )


def png(
    *extra_chunks,
    image_data=None,
    trailing=b"",
    size=(1, 1),
    depth=8,
    color=2,
    methods=(0, 0, 0),
):
    header = struct.pack(">IIBBBBB", *size, depth, color, *methods)
    if image_data is None:
        image_data = zlib.compress(b"\0\0\0\0")
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", header)
        + b"".join(png_chunk(*extra) for extra in extra_chunks)
        + png_chunk(b"IDAT", image_data)
        + png_chunk(b"IEND", b"")
        + trailing
    )


def stored_png(row, **header):
    """A PNG whose rows appear in the file as written, because they are not deflated."""
    return png(image_data=zlib.compress(row, 0), **header)


def noisy_png(seed=NOISY_PIXEL_SEED, trailing=b""):
    source = random.Random(seed)
    rows = b"".join(b"\0" + source.randbytes(600) for _ in range(200))
    return png(image_data=zlib.compress(rows, 1), size=(200, 200), trailing=trailing)


# The same as PROJECTION_ONLY, but legal in the scans of jpeg().
JPEG_PROJECTION_ONLY = b"mo\x83ck:\x90//recording@frame/"
# The random image data of noisy_jpeg() that forms "scheme://user@" in the projection.
NOISY_JPEG_SEED = 361
JPEG_START = b"\xff\xd8"
JPEG_END = b"\xff\xd9"


def jpeg_segment(marker, payload):
    return bytes((0xFF, marker)) + struct.pack(">H", len(payload) + 2) + payload


JPEG_QUANTIZATION = jpeg_segment(0xDB, b"\0" + b"\1" * 64)


def jpeg_huffman(table, symbols=bytes((7, 6, 5, 4, 3, 2, 1))):
    """Codes 0, 10, 110 and so on. With their values, each fills exactly one byte."""
    counts = b"\1" * len(symbols) + bytes(16 - len(symbols))
    return jpeg_segment(0xC4, bytes((table,)) + counts + symbols)


def jpeg_frame(width, height=8, sampling=0x11, precision=8, components=1):
    header = struct.pack(">BHHB", precision, height, width, components)
    return jpeg_segment(
        0xC0, header + b"".join(bytes((i + 1, sampling, 0)) for i in range(components))
    )


JPEG_TABLES = (JPEG_QUANTIZATION, jpeg_huffman(0x00), jpeg_huffman(0x10))
JPEG_SCAN = jpeg_segment(0xDA, b"\1\1\0\0\x3f\0")


def jpeg(data, *extra, tables=JPEG_TABLES, frame=None, scan=JPEG_SCAN, end=JPEG_END):
    """A gray JPEG whose image data is `data`, of which every 64 bytes are one block.

    Bytes above 0xFD are not legal in it. Without a frame, zeros fill the last block.
    """
    if frame is None:
        data = data.ljust(-(-len(data) // 64) * 64, b"\0")
        frame = jpeg_frame(len(data) // 8)
    return b"".join((JPEG_START, *extra, *tables, frame, scan, data, end))


# 33 by 17 pixels in color with 4:2:0 sampling, written by libjpeg-turbo.
COLOR_JPEG = base64.b64decode(
    "/9j/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6j"
    "q62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSk"
    "pKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAARACEDASIAAhEBAxEB/8QAGAABAQEBAQAA"
    "AAAAAAAAAAAAAAECAwT/xAAuEAABAwEDCQkBAAAAAAAAAAABAAIRMQMSISJBUWFxgbHB4TNDUlNy"
    "c5GS0fD/xAAYAQADAQEAAAAAAAAAAAAAAAAAAQMCBP/EABoRAQACAwEAAAAAAAAAAAAAAAARQTFh"
    "8EL/2gAMAwEAAhEDEQA/AMyWHJiAJvAZqTH9RJDCQQ0GkRsUDi4EgzjGynJR1y8dGYzMY9EZCiXT"
    "Mm7R0aqqscSC5xbd05uGFELSS5oDo1YqSSSMoY12cUVJJftPMtPjqit4+M/Z34izHQpC21Xb+a0O"
    "79k8ERO+0l47blZVHqPNLPtd4RFtWnlRESdj/9k="
)


def noisy_jpeg(seed=NOISY_JPEG_SEED, size=64 * 1024):
    source = random.Random(seed)
    return jpeg(bytes(source.choices(range(0xFE), k=size)))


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


def load_audit():
    spec = importlib.util.spec_from_file_location("artifact_audit", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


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

    def assert_passes(self, name, payload):
        result = run_audit(SCRIPT, name, payload)
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        report = json.loads(result.stdout.partition(" ")[2])
        self.assertEqual(report["findings"], [])
        self.assertEqual(report["locations"], [])

    def assert_located(self, report, payload, offset, name="capture.png"):
        digest = hashlib.sha256(payload).hexdigest()
        name_digest = hashlib.sha256(name.encode()).hexdigest()
        self.assertTrue(report["locations"])
        for location in report["locations"]:
            self.assertEqual(location["fileSha256"], digest)
            self.assertEqual(location["entryNameSha256"], name_digest)
        self.assertIn(offset, {place["offset"] for place in report["locations"]})

    def test_png_text_chunk_credentials_are_found(self):
        uri = URI.encode()
        packed = zlib.compress(uri)
        cases = {
            "tEXt": ((b"tEXt", b"Comment\0" + uri), "png_metadata_projection"),
            "zTXt": ((b"zTXt", b"Comment\0\0" + packed), "png_compressed_"),
            "iTXt plain": (
                (b"iTXt", b"Comment\0\0\0en\0\0" + uri),
                "png_metadata_projection",
            ),
            "iTXt compressed": (
                (b"iTXt", b"Comment\0\1\0en\0\0" + packed),
                "png_compressed_",
            ),
            "iCCP": ((b"iCCP", b"Profile\0\0" + packed), "png_compressed_"),
            "private chunk": ((b"quAL", uri), "png_metadata_projection"),
        }
        for label, (extra, scan_path) in cases.items():
            with self.subTest(chunk=label):
                payload = png(extra)
                report = self.assert_blocked(
                    "capture.png", payload, redacted=(URI, USERINFO)
                )
                self.assertGreater(report["db_credentials"], 0)
                self.assertEqual(
                    {finding["detector"] for finding in report["findings"]},
                    {"url_userinfo"},
                )
                self.assertTrue(
                    any(
                        finding["scanPath"].startswith(scan_path)
                        for finding in report["findings"]
                    )
                )
                compressed = scan_path == "png_compressed_"
                self.assert_located(
                    report,
                    payload,
                    payload.index(extra[0]) - 4
                    if compressed
                    else payload.index(USERINFO.encode()),
                )

    def test_png_compressed_text_gets_every_check(self):
        for secret, known in ((KNOWN, (KNOWN,)), ("password=fake-audit-value", ())):
            for encoding in ("utf-8", "utf-16-le"):
                with self.subTest(known=bool(known), encoding=encoding):
                    packed = zlib.compress(secret.encode(encoding))
                    payload = png((b"zTXt", b"Comment\0\0" + packed))
                    self.assert_blocked("capture.png", payload, known, (secret,))

    def test_png_compressed_text_is_found_in_other_carriers(self):
        text_chunk = (b"zTXt", b"Comment\0\0" + zlib.compress(URI.encode()))
        payload = png(text_chunk)
        nested = png((b"zTXt", b"Comment\0\0" + zlib.compress(payload)))
        cases = {
            "renamed.bin": payload,
            "trace.zip": archive("resources/0123", payload),
            "body.json": json.dumps(
                {"body": base64.b64encode(payload).decode()}
            ).encode(),
            "nested.png": nested,
            "polyglot.png": payload + archive("clean.txt", b"clean"),
            "truncated.png": payload[:-20],
            "bad-crc.png": payload.replace(b"zTXtComment", b"zTXtcomment"),
        }
        for name, raw in cases.items():
            with self.subTest(name=name):
                report = self.assert_blocked(name, raw, redacted=(URI, USERINFO))
                self.assertGreater(report["db_credentials"], 0)

    def test_png_trailing_data_is_found(self):
        cases = {
            "plain": (URI.encode(), USERINFO.encode()),
            "utf-16-le": (URI.encode("utf-16-le"), USERINFO.encode("utf-16-le")),
            "utf-16-be": (URI.encode("utf-16-be"), USERINFO.encode("utf-16-be")[1:]),
            "projection only": (PROJECTION_ONLY, b"recording@"),
        }
        for label, (trailing, matched) in cases.items():
            with self.subTest(trailing=label):
                payload = noisy_png(trailing=b"\n" + trailing)
                report = self.assert_blocked(
                    "capture.png", payload, redacted=(URI, USERINFO, "recording@frame")
                )
                self.assertIn(
                    ("url_userinfo", "png_metadata_projection"),
                    {(f["detector"], f["scanPath"]) for f in report["findings"]},
                )
                self.assert_located(report, payload, payload.index(matched))

    def test_png_utf16_metadata_is_found_by_projection(self):
        for encoding in ("utf-16-le", "utf-16-be"):
            for chunk_type in (b"tEXt", b"eXIf"):
                with self.subTest(encoding=encoding, chunk=chunk_type):
                    payload = png((chunk_type, b"Comment\0" + URI.encode(encoding)))
                    report = self.assert_blocked(
                        "capture.png", payload, redacted=(URI, USERINFO)
                    )
                    self.assertIn(
                        "png_metadata_projection",
                        {finding["scanPath"] for finding in report["findings"]},
                    )

    def test_png_image_data_is_still_checked(self):
        # Stored, not deflated, so the pixels appear as written in the file.
        for label, pixels, known in (
            ("plain url", URI.encode(), ()),
            ("utf-16 url", URI.encode("utf-16-le"), ()),
            ("known secret", KNOWN.encode(), (KNOWN,)),
            ("assignment", b"password=fake-audit-value", ()),
            ("split assignment", b"pass\xffword=\xfefake-audit-value", ()),
        ):
            with self.subTest(pixels=label):
                payload = stored_png(b"\0" + pixels, size=(len(pixels), 1), color=0)
                self.assert_blocked(
                    "capture.png", payload, known, (URI, USERINFO, "fake-audit-value")
                )

    def test_random_pixel_png_without_credentials_passes(self):
        payload = noisy_png()
        self.assert_passes("capture.png", payload)
        self.assert_passes("trace.zip", archive("resources/0123", payload))
        for seed in range(5):
            with self.subTest(seed=seed):
                self.assert_passes("capture.png", noisy_png(seed))

    def test_malformed_png_keeps_every_check(self):
        # Same pixels as the passing image, so only validity decides the outcome.
        valid = noisy_png()
        header_end = valid.index(b"IDAT") - 4
        idat_end = valid.index(b"IEND") - 4
        pixels = valid[header_end + 8 : idat_end - 4]
        bad_crc = bytearray(valid)
        bad_crc[idat_end - 1] ^= 1
        cases = {
            "image crc": bytes(bad_crc),
            "end crc": valid[:-1] + b"\0",
            "no end": valid[:idat_end],
            "truncated image": valid[: idat_end - 5],
            "signature": b"\x88" + valid[1:],
            "no header": valid[:8] + valid[header_end:],
            "chunk type": valid.replace(b"IDAT", b"ID\0T"),
            "length": valid[:header_end] + b"\xff" + valid[header_end + 1 :],
            "non-empty end": valid[:idat_end] + png_chunk(b"IEND", b"x"),
            # Correct CRCs around data that is not one whole zlib stream.
            "partial pixels": png(image_data=pixels[:-4], size=(200, 200)),
            "data after pixels": png(
                image_data=zlib.compress(b"\0\0\0\0") + PROJECTION_ONLY
            ),
            "not pixels": png(image_data=PROJECTION_ONLY),
        }
        for label, payload in cases.items():
            with self.subTest(damage=label):
                report = self.assert_blocked(
                    "capture.png", payload, redacted=("recording@frame",)
                )
                self.assertEqual(
                    [(f["detector"], f["scanPath"]) for f in report["findings"]],
                    [("url_userinfo", "ascii_projection")],
                )

    def test_every_legal_png_pixel_format_is_exempt(self):
        # 48 bytes a row, which the projection turns into "scheme://user@".
        row = b"\0" + PROJECTION_ONLY.ljust(48, b"\0")
        channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
        depths = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16)}
        for color, samples in channels.items():
            for depth in depths.get(color, (8, 16)):
                with self.subTest(color=color, depth=depth):
                    width = 48 * 8 // (samples * depth)
                    self.assert_passes(
                        "capture.png",
                        stored_png(row, size=(width, 1), color=color, depth=depth),
                    )
        # A row of 377 single bits also takes 48 bytes.
        self.assert_passes(
            "capture.png", stored_png(row, size=(377, 1), color=0, depth=1)
        )

    def test_png_header_must_describe_its_pixels(self):
        # Correct CRCs and one whole zlib stream, so only the header or rows are wrong.
        row = b"\0" + PROJECTION_ONLY.ljust(48, b"\0")
        valid = {"size": (48, 1), "color": 0}
        self.assert_passes("capture.png", stored_png(row, **valid))
        cases = {
            "zero width": {"size": (0, 1)},
            "zero height": {"size": (48, 0)},
            "width above limit": {"size": (2**31, 1)},
            "height above limit": {"size": (48, 2**31)},
            "too few pixels": {"size": (48, 2)},
            "too many pixels": {"size": (47, 1)},
            "largest size": {"size": (2**31 - 1, 2**31 - 1)},
            "unknown depth": {"size": (128, 1), "depth": 3},
            "zero depth": {"depth": 0},
            "unknown color type": {"color": 5},
            "depth not allowed for color": {"size": (32, 1), "color": 2, "depth": 4},
            "palette depth": {"size": (24, 1), "color": 3, "depth": 16},
            "compression method": {"methods": (1, 0, 0)},
            "filter method": {"methods": (0, 1, 0)},
            "interlaced": {"methods": (0, 0, 1)},
            "interlace method": {"methods": (0, 0, 2)},
        }
        payloads = {
            label: stored_png(row, **{**valid, **change})
            for label, change in cases.items()
        }
        payloads["row filter"] = stored_png(b"\5" + row[1:], **valid)
        for label, payload in payloads.items():
            with self.subTest(damage=label):
                report = self.assert_blocked(
                    "capture.png", payload, redacted=("recording@frame",)
                )
                self.assertEqual(
                    [(f["detector"], f["scanPath"]) for f in report["findings"]],
                    [("url_userinfo", "ascii_projection")],
                )

    def test_png_rows_are_checked_across_inflation_steps(self):
        module = load_audit()
        width, height = 1000, 1100
        header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
        rows = bytearray((1 + 3 * width) * height)

        def accepted(pixels, budget):
            stream = zlib.compress(bytes(pixels))
            return module.is_complete_image(
                stream, header, [(0, 100), (100, len(stream))], budget
            )

        budget = [len(rows)]
        self.assertTrue(accepted(rows, budget))
        self.assertEqual(budget, [0])
        self.assertFalse(accepted(rows, [len(rows) - 1]))
        for row in (0, 700, height - 1):
            damaged = bytearray(rows)
            damaged[row * (1 + 3 * width)] = 5
            self.assertFalse(accepted(damaged, [len(rows)]))
        # The size check alone would accept an empty stream for an image without rows.
        for size in ((0, 1), (1, 0), (2**31, 1), (1, 2**31)):
            illegal = struct.pack(">IIBBBBB", *size, 8, 2, 0, 0, 0)
            self.assertIsNone(module.png_image_layout(illegal))
        # A bomb stops at its first step past the declared size.
        budget = [module.MAX_PNG_PIXEL_BYTES]
        self.assertFalse(accepted(bytes(40 * 1024 * 1024), budget))
        self.assertLess(module.MAX_PNG_PIXEL_BYTES - budget[0], 5 * 1024 * 1024)

    def test_random_jpeg_without_credentials_passes(self):
        for label, payload in (
            ("random", noisy_jpeg()),
            ("crafted", jpeg(JPEG_PROJECTION_ONLY)),
        ):
            with self.subTest(pixels=label):
                self.assert_passes("frame.jpeg", payload)
                self.assert_passes("trace.zip", archive("resources/0123", payload))
                # The same bytes outside a JPEG are still reported.
                report = self.assert_blocked("frame.jpeg", b"\n" + payload)
                self.assertEqual(
                    [(f["detector"], f["scanPath"]) for f in report["findings"]],
                    [("url_userinfo", "ascii_projection")],
                )
        for seed in range(5):
            with self.subTest(seed=seed):
                self.assert_passes("frame.jpeg", noisy_jpeg(seed))

    def test_jpeg_metadata_credentials_are_found(self):
        uri = URI.encode()
        xmp = (
            b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:li>%s</rdf:li></x:xmpmeta>"
        )
        exif = b"Exif\0\0II*\0\x08\0\0\0"
        cases = {
            "comment": (0xFE, uri),
            "exif": (0xE1, exif + uri),
            "exif utf-16-le": (0xE1, exif + URI.encode("utf-16-le")),
            "exif utf-16-be": (0xE1, exif + URI.encode("utf-16-be")),
            "xmp": (0xE1, xmp % uri),
            "icc profile": (0xE2, b"ICC_PROFILE\0\1\1" + uri),
            "photoshop": (0xED, b"Photoshop 3.0\0" + uri),
            "private segment": (0xEF, uri),
            "projection only": (0xFE, PROJECTION_ONLY),
        }
        for label, (marker, content) in cases.items():
            segment = jpeg_segment(marker, content)
            clean = noisy_jpeg()
            scan = clean.index(JPEG_SCAN)
            for place, payload in (
                ("first", clean[:2] + segment + clean[2:]),
                ("before the scan", clean[:scan] + segment + clean[scan:]),
            ):
                with self.subTest(segment=label, place=place):
                    report = self.assert_blocked(
                        "frame.jpeg", payload, redacted=(URI, USERINFO)
                    )
                    self.assertGreater(report["db_credentials"], 0)
                    self.assertEqual(
                        {finding["detector"] for finding in report["findings"]},
                        {"url_userinfo"},
                    )
                    self.assertIn(
                        "jpeg_metadata_projection",
                        {finding["scanPath"] for finding in report["findings"]},
                    )

    def test_jpeg_metadata_gets_every_check(self):
        for secret, known in (
            (KNOWN, (KNOWN,)),
            ("password=fake-audit-value", ()),
            ("Bearer fake-audit-value", ()),
        ):
            for encoding in ("utf-8", "utf-16-le"):
                with self.subTest(known=bool(known), encoding=encoding):
                    segment = jpeg_segment(0xFE, (" " + secret).encode(encoding))
                    payload = JPEG_START + segment + noisy_jpeg()[2:]
                    self.assert_blocked("frame.jpeg", payload, known, (secret,))

    def test_jpeg_trailing_data_is_found(self):
        for label, trailing in (
            ("plain", URI.encode()),
            ("utf-16-le", URI.encode("utf-16-le")),
            ("projection only", PROJECTION_ONLY),
            ("second image", jpeg(b"", jpeg_segment(0xFE, URI.encode()))),
        ):
            with self.subTest(trailing=label):
                self.assert_blocked(
                    "frame.jpeg",
                    noisy_jpeg() + b"\n" + trailing,
                    redacted=(URI, USERINFO, "recording@frame"),
                )

    def test_jpeg_image_data_is_still_checked(self):
        for label, pixels, known in (
            ("plain url", URI.encode(), ()),
            ("utf-16 url", URI.encode("utf-16-le"), ()),
            ("known secret", KNOWN.encode(), (KNOWN,)),
            ("assignment", b"password=fake-audit-value", ()),
            ("split assignment", b"pass\x83word=\x90fake-audit-value", ()),
        ):
            with self.subTest(pixels=label):
                # A match that the image data explains does not hide the others.
                payload = jpeg(JPEG_PROJECTION_ONLY + b"\n" + pixels)
                self.assert_blocked(
                    "frame.jpeg", payload, known, (URI, USERINFO, "fake-audit-value")
                )

    def test_malformed_jpeg_keeps_every_check(self):
        # The image data is the same as in a passing image. Only validity decides.
        data = JPEG_PROJECTION_ONLY.ljust(64, b"\0") + bytes(64)
        valid = jpeg(data)
        self.assert_passes("frame.jpeg", valid)
        quantization, dc, ac = JPEG_TABLES
        color = jpeg_segment(0xDA, b"\3\1\0\2\0\3\0\0\x3f\0")
        block, last_block = data[:64], data[64:]
        same_component = struct.pack(">BHHB", 8, 8, 8, 3) + b"\1\x11\0" * 3

        def tables(*replacement):
            return jpeg(data, tables=replacement)

        cases = {
            "no end": valid[:-2],
            "half an end": valid[:-1],
            "truncated": valid[:-70],
            "truncated, then ended": valid[:-3] + JPEG_END,
            "one block short": valid[:-66] + JPEG_END,
            "one byte long": valid[:-2] + b"\0" + JPEG_END,
            "one block long": valid[:-2] + bytes(64) + JPEG_END,
            "unused level code": jpeg(
                b"\x83" + data[1:63],
                tables=(quantization, jpeg_huffman(0x00, b"\7"), ac),
                frame=jpeg_frame(8),
            ),
            "unused coefficient code": jpeg(data[:-1] + b"\xfe"),
            "marker in the scan": jpeg(data[:-2] + b"\xff\xfe"),
            "second scan": valid[:-2] + JPEG_SCAN + data + JPEG_END,
            "no start": b"\xff\xd9" + valid[2:],
            "byte between segments": valid[:2] + b"\0" + valid[2:],
            "segment prefix": valid[:2] + b"\0\xfe\0\2" + valid[2:],
            "segment length": valid[:2] + b"\xff\xfe\0\1" + valid[2:],
            "segment past the end": valid[:2] + b"\xff\xfe\xff\xff" + valid[2:],
            "unknown segment": jpeg(data, jpeg_segment(0xC8, b"")),
            "progressive": valid.replace(b"\xff\xc0", b"\xff\xc2"),
            "no frame": jpeg(data, frame=b""),
            "two frames": jpeg(data, jpeg_frame(16)),
            "zero width": jpeg(data, frame=jpeg_frame(0)),
            "zero height": jpeg(data, frame=jpeg_frame(16, 0)),
            "too wide": jpeg(data, frame=jpeg_frame(17)),
            "too high": jpeg(data, frame=jpeg_frame(16, 9)),
            "too small": jpeg(data, frame=jpeg_frame(8)),
            "largest size": jpeg(data, frame=jpeg_frame(65535, 65535)),
            "12 bits": jpeg(data, frame=jpeg_frame(16, precision=12)),
            "no sampling": jpeg(data, frame=jpeg_frame(16, sampling=0x01)),
            "sampling above 4": jpeg(data, frame=jpeg_frame(16, sampling=0x51)),
            "two components": jpeg(
                data,
                frame=jpeg_frame(8, components=2),
                scan=jpeg_segment(0xDA, b"\2\1\0\2\0\0\x3f\0"),
            ),
            "same component": jpeg(
                block * 3,
                frame=jpeg_segment(0xC0, same_component),
                scan=jpeg_segment(0xDA, b"\3" + b"\1\0" * 3 + b"\0\x3f\0"),
            ),
            "frame without its scan": jpeg(data, frame=jpeg_frame(8, components=3)),
            "scan without its frame": jpeg(data, scan=color),
            "too many blocks": jpeg(
                data.ljust(12 * 64, b"\0"),
                frame=jpeg_frame(16, 16, 0x22, components=3),
                scan=color,
            ),
            "scan count": jpeg(data, scan=jpeg_segment(0xDA, b"\2\1\0\0\x3f\0")),
            "long scan header": jpeg(
                data, scan=jpeg_segment(0xDA, b"\1\1\0\0\0\x3f\0")
            ),
            "other component": jpeg(data, scan=jpeg_segment(0xDA, b"\1\2\0\0\x3f\0")),
            "partial spectrum": jpeg(data, scan=jpeg_segment(0xDA, b"\1\1\0\0\x3e\0")),
            "missing level table": jpeg(
                data, scan=jpeg_segment(0xDA, b"\1\1\x10\0\x3f\0")
            ),
            "missing coefficient table": jpeg(
                data, scan=jpeg_segment(0xDA, b"\1\1\1\0\x3f\0")
            ),
            "coefficient past the block": jpeg(
                data[:33],
                tables=(quantization, dc, jpeg_huffman(0x10, b"\x17\x16")),
                frame=jpeg_frame(8),
            ),
            "no quantization": tables(dc, ac),
            "16-bit quantization": tables(
                *JPEG_TABLES, jpeg_segment(0xDB, b"\x10" + b"\1" * 64)
            ),
            "zero quantization": tables(jpeg_segment(0xDB, bytes(65)), dc, ac),
            "short quantization": tables(
                quantization, jpeg_segment(0xDB, b"\1"), dc, ac
            ),
            "no code table": tables(quantization, dc),
            "repeated code table": tables(quantization, dc, ac, ac),
            "code table number": tables(quantization, dc, ac, jpeg_huffman(0x02)),
            "short code table": tables(
                quantization, dc, ac, jpeg_segment(0xC4, b"\1\1")
            ),
            "too many codes": tables(
                quantization, dc, ac, jpeg_segment(0xC4, b"\1\3" + bytes(18))
            ),
            "level of 12 bits": tables(quantization, dc, ac, jpeg_huffman(1, b"\x0c")),
            "coefficient of 11 bits": tables(
                quantization, dc, ac, jpeg_huffman(0x11, b"\x0b")
            ),
            "run without a coefficient": tables(
                quantization, dc, ac, jpeg_huffman(0x11, b"\x10")
            ),
            "restart without an interval": jpeg(
                block + b"\xff\xd0" + last_block, frame=jpeg_frame(16)
            ),
            "interval length": jpeg(data, jpeg_segment(0xDD, b"\0\0\2")),
        }
        interval = jpeg_segment(0xDD, b"\0\1")
        for label, scan in (
            ("no restart", data),
            ("missing interval", block),
            ("restart number", block + b"\xff\xd1" + last_block),
            ("restart position", data[:32] + b"\xff\xd0" + data[32:]),
            ("late restart", block + b"\xff\xd0" + last_block + b"\xff\xd1"),
        ):
            cases[label] = jpeg(scan, interval, frame=jpeg_frame(16))
        for label, payload in cases.items():
            with self.subTest(damage=label):
                report = self.assert_blocked(
                    "frame.jpeg", payload, redacted=("recording@frame",)
                )
                self.assertEqual(
                    {(f["detector"], f["scanPath"]) for f in report["findings"]},
                    {("url_userinfo", "ascii_projection")},
                )

    def test_legal_jpeg_scans_are_exempt(self):
        block = JPEG_PROJECTION_ONLY.ljust(64, b"\0")
        color = jpeg_segment(0xDA, b"\3\1\0\2\0\3\0\0\x3f\0")
        restarts = b"".join(
            block + bytes((0xFF, 0xD0 + index % 8)) for index in range(9)
        )
        cases = {
            "gray with any sampling": jpeg(block, frame=jpeg_frame(8, sampling=0x22)),
            "4:4:4": jpeg(block * 3, frame=jpeg_frame(8, components=3), scan=color),
            "restarts": jpeg(
                restarts + block,
                jpeg_segment(0xDD, b"\0\1"),
                frame=jpeg_frame(80),
            ),
            "short last interval": jpeg(
                block * 2 + b"\xff\xd0" + block,
                jpeg_segment(0xDD, b"\0\2"),
                frame=jpeg_frame(24),
            ),
        }
        for label, payload in cases.items():
            with self.subTest(scan=label):
                self.assert_passes("frame.jpeg", payload)

    def test_real_jpeg_scan_is_checked_to_its_last_bit(self):
        module = load_audit()
        end = len(COLOR_JPEG) - 2

        def spans(raw, budget=1024):
            return module.jpeg_image_data(raw, [budget])

        start = COLOR_JPEG.index(b"\xff\xda") + 14
        self.assertEqual(spans(COLOR_JPEG), [(start, end)])
        self.assertEqual(spans(COLOR_JPEG, end - start), [(start, end)])
        self.assertEqual(spans(COLOR_JPEG, end - start - 1), [])
        # Padding must be ones.
        self.assertEqual(COLOR_JPEG[end - 1] & 1, 1)
        padding = COLOR_JPEG[: end - 1] + bytes((COLOR_JPEG[end - 1] ^ 1,)) + JPEG_END
        self.assertEqual(spans(padding), [])
        for size in range(end):
            self.assertEqual(spans(COLOR_JPEG[:size]), [])
            if size >= start:
                self.assertEqual(spans(COLOR_JPEG[:size] + JPEG_END), [])

    def test_jpeg_scan_ends_with_its_last_block(self):
        module = load_audit()
        # Codes of one bit, so ones, also those past the end, are blocks of two bits.
        table = module.jpeg_huffman_table(1, b"\2" + bytes(15), b"\7\0")
        for data, units, complete in (
            (b"\xff\0", 3, True),
            (b"\xff\0", 4, True),
            (b"\xff\0", 5, False),
            (b"\xff\0\xff\0", 5, True),
            (b"\xff\0\xff\0", 4, False),
            (b"", 1, False),
        ):
            with self.subTest(data=data, units=units):
                self.assertEqual(
                    module.is_complete_scan(data, [(table, table)], units), complete
                )

    def test_jpeg_scans_share_a_size_limit(self):
        frames = io.BytesIO()
        with zipfile.ZipFile(frames, "w") as z:
            z.writestr("resources/1", noisy_jpeg())
            z.writestr("resources/2", noisy_jpeg())
        self.assert_passes("trace.zip", frames.getvalue())
        report = self.audit_with_limit(
            "MAX_JPEG_SCAN_BYTES", 100_000, frames.getvalue()
        )
        self.assertEqual(report, [("url_userinfo", "ascii_projection")])

    def test_unreadable_png_compressed_chunks_fail_closed(self):
        packed = zlib.compress(b"synthetic comment")
        cases = {
            "corrupt": (b"zTXt", b"Comment\0\0" + packed[:4] + b"\xff" + packed[5:]),
            "truncated": (b"zTXt", b"Comment\0\0" + packed[:-1]),
            "empty": (b"zTXt", b"Comment\0\0"),
            "extra data": (b"iCCP", b"Profile\0\0" + packed + packed),
            "method": (b"zTXt", b"Comment\0\1" + packed),
            "separator": (b"zTXt", b"Comment"),
            "text flag": (b"iTXt", b"Comment\0\2\0\0\0" + packed),
            "text method": (b"iTXt", b"Comment\0\1\1\0\0" + packed),
            "text fields": (b"iTXt", b"Comment\0\1\0en"),
        }
        for label, extra in cases.items():
            with self.subTest(chunk=label):
                payload = png(extra)
                report = self.assert_blocked("capture.png", payload)
                self.assertEqual(
                    [(f["detector"], f["scanPath"]) for f in report["findings"]],
                    [("png_chunk_unreadable", "png_chunk")],
                )
                self.assert_located(report, payload, payload.index(extra[0]) - 4)

    def test_png_decompression_bombs_fail_closed(self):
        megabyte = 1024 * 1024
        # Compresses less than 100 times, so only the absolute size limit applies.
        filler = random.Random(7).randbytes(megabyte // 64)
        cases = {
            "ratio": (b"zTXt", b"Comment\0\0" + zlib.compress(bytes(megabyte))),
            "size": (b"iCCP", b"Profile\0\0" + zlib.compress(filler * 260)),
        }
        for label, extra in cases.items():
            with self.subTest(limit=label):
                payload = png(extra)
                report = self.assert_blocked("capture.png", payload)
                self.assertEqual(
                    [(f["detector"], f["scanPath"]) for f in report["findings"]],
                    [("png_chunk_limit", "png_chunk")],
                )
                self.assert_located(report, payload, payload.index(extra[0]) - 4)

    def audit_with_limit(self, limit, value, payload):
        # Reaching the real totals would take a test many seconds.
        module = load_audit()
        self.assertGreater(getattr(module, limit), value)
        setattr(module, limit, value)
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "capture.png").write_bytes(payload)
            with self.assertRaises(module.AuditFailure) as failure:
                module.audit(Path(tmp))
        report = json.loads(str(failure.exception).removeprefix(REPORT_PREFIX))
        return [(f["detector"], f["scanPath"]) for f in report["findings"]]

    def test_png_chunks_share_the_expanded_byte_budget(self):
        extra = (b"zTXt", b"Comment\0\0" + zlib.compress(b"synthetic " * 60))
        self.assertEqual(
            self.audit_with_limit("MAX_EXPANDED_BYTES", 1000, png(extra, extra)),
            [("png_chunk_limit", "png_chunk")],
        )

    def test_png_image_data_bomb_keeps_every_check(self):
        self.assertEqual(
            self.audit_with_limit("MAX_PNG_PIXEL_BYTES", 100_000, noisy_png()),
            [("url_userinfo", "ascii_projection")],
        )

    def test_locations_identify_the_file_without_its_contents(self):
        lead = "é\x1b[31m ".encode() + b"\xff\xe2\x82 status=ok\n"
        scheme = URI.index(USERINFO)
        for name, payload, offset in (
            ("plain.log", lead + URI.encode(), len(lead) + scheme),
            ("bom.txt", codecs.BOM_UTF8 + lead + URI.encode(), 3 + len(lead) + scheme),
            (
                "wide.txt",
                codecs.BOM_UTF16_LE + ("é\n" + URI).encode("utf-16-le"),
                6 + 2 * scheme,
            ),
            ("line.jsonl", b'{"ok":1}\n' + json.dumps({"m": URI}).encode(), 9),
        ):
            with self.subTest(name=name):
                report = self.assert_blocked(name, payload, redacted=(URI, USERINFO))
                self.assert_located(report, payload, offset, name)
                self.assertEqual(report["locationsOmitted"], 0)
                self.assertEqual(
                    {place["offset"] for place in report["locations"]}, {offset}
                )

        # A decoded body may be only the credential, so its digest is not reported.
        body = json.dumps({"body": base64.b64encode(URI.encode()).decode()}).encode()
        report = self.assert_blocked(
            "body.json", body, redacted=(hashlib.sha256(URI.encode()).hexdigest(),)
        )
        self.assert_located(report, body, 0, "body.json")

        payload = (URI + "\n").encode() * 50
        report = self.assert_blocked("many.log", payload, redacted=(URI, USERINFO))
        self.assertEqual(len(report["locations"]), 20)
        self.assertEqual(report["locationsOmitted"], report["secret"] - 20)

    def test_archive_in_decoded_content_is_reported_as_its_file(self):
        # The member or its name may be only the credential, so neither is digested.
        assignment = "password=fake-audit-value"
        for label, member, content, known in (
            ("url", "a.txt", URI, ()),
            ("known secret", "a.txt", KNOWN, (KNOWN,)),
            ("member name", assignment, "clean", ()),
        ):
            packed = archive(member, content.encode())
            body = json.dumps({"body": base64.b64encode(packed).decode()}).encode()
            text_chunk = (b"zTXt", b"Comment\0\0" + zlib.compress(packed))
            image = png(text_chunk)
            nested = archive("inner.zip", packed)
            digests = {
                hashlib.sha256(value).hexdigest()
                for value in (content.encode(), member.encode(), packed)
            }
            for name, payload, offset in (
                ("body.json", body, 0),
                ("capture.png", image, image.index(b"zTXt") - 4),
                (
                    "nested.json",
                    json.dumps({"body": base64.b64encode(nested).decode()}).encode(),
                    0,
                ),
            ):
                with self.subTest(credential=label, carrier=name):
                    report = self.assert_blocked(
                        name, payload, known, (URI, USERINFO, assignment, *digests)
                    )
                    self.assert_located(report, payload, offset, name)
                    self.assertEqual(
                        {place["offset"] for place in report["locations"]}, {offset}
                    )

            # The members of a published archive are still reported as themselves.
            with self.subTest(credential=label, carrier="published archive"):
                outer = archive("resource.json", body)
                report = self.assert_blocked("trace.zip", outer, known)
                self.assert_located(report, body, 0, "resource.json")

    def test_credential_in_a_name_is_reported_without_an_offset(self):
        name = "password=fake-audit-name.log"
        report = self.assert_blocked(name, b"clean", redacted=(name, "fake-audit-name"))
        self.assert_located(report, b"clean", None, name)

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
