"""Tests for the recipe's own checks: each must reject what it is there to reject."""

import base64
import hashlib
import io
import re
import tempfile
import unittest
import zipfile
from pathlib import Path

import audit_builder
import notices
import qualify

BUILD_INFORMATION = """
General configuration for OpenCV 5.1.0 =====================================
  C/C++:
    Extra dependencies:          /usr/lib/x86_64-linux-gnu/libz.so dl m pthread rt
    3rdparty dependencies:

  OpenCV modules:
    To be built:                 core features flann geometry imgcodecs imgproc python3 videoio
    Disabled:                    world
    Non-free algorithms:         NO

  Media I/O: 
    ZLib:                        /usr/lib/x86_64-linux-gnu/libz.so (ver 1.3.1)
    GIF:                         NO

  Video I/O:
    Orbbec:                      NO

  Parallel framework:            pthreads

  Other third-party libraries:
    Intel IPP:                   NO

"""


def wheel(files: dict[str, bytes], tamper: str | None = None) -> zipfile.ZipFile:
    info = "opencv_python_headless-1.dist-info"
    notice = notices.NOTICE_FILE.read_bytes()
    content = {
        qualify.EXTENSION: b"\x7fELF",
        "cv2/LICENSE.txt": b"MIT",
        "cv2/LICENSE-3RD-PARTY.txt": notice,
        f"{info}/LICENSE-3RD-PARTY.txt": notice,
        f"{info}/METADATA": b"Requires-Dist: numpy>=2\n",
    } | files
    rows = [
        f"{name},sha256={base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b'=').decode()},{len(data)}"
        for name, data in content.items()
    ]
    content[f"{info}/RECORD"] = "\n".join([*rows, f"{info}/RECORD,,"]).encode()
    if tamper:
        content[tamper] += b"changed"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in content.items():
            archive.writestr(name, data)
    return zipfile.ZipFile(buffer)


def archive_failures(archive: zipfile.ZipFile) -> list[str]:
    report = qualify.Report()
    qualify.check_archive(report, archive)
    return [item["name"] for item in report.checks if item["status"] == "fail"]


class WheelContents(unittest.TestCase):
    def test_accepts_a_clean_wheel(self):
        self.assertEqual(archive_failures(wheel({})), [])

    def test_rejects_changed_content(self):
        failures = archive_failures(wheel({}, tamper="cv2/LICENSE.txt"))
        self.assertEqual(failures, ["wheel RECORD matches its files"])

    def test_rejects_build_tools_and_extra_binaries(self):
        for name, data in (
            ("setuptools/__init__.py", b""),
            ("cv2/_vendor/pkg_resources/__init__.py", b""),
            ("opencv_python_headless.libs/libavformat.so", b"\x7fELF"),
        ):
            with self.subTest(name):
                self.assertIn(
                    "no compiler, setuptools or extra native file in the wheel",
                    archive_failures(wheel({name: data})),
                )

    def test_rejects_the_upstream_notice_file(self):
        failures = archive_failures(wheel({"cv2/LICENSE-3RD-PARTY.txt": b"FFmpeg ..."}))
        self.assertEqual(failures, ["corrected notices are in the wheel"])


class Binary(unittest.TestCase):
    def test_reads_dependencies_and_search_paths(self):
        needed, paths = qualify.dynamic_section(
            " 0x01 (NEEDED)   Shared library: [libz.so.1]\n"
            " 0x1d (RUNPATH)  Library runpath: [/build/lib]\n"
        )
        self.assertEqual((needed, paths), ({"libz.so.1"}, ["/build/lib"]))

    def test_finds_the_rejected_libraries(self):
        for label, content in (
            ("OpenSSL", b"OpenSSL 1.1.1w  11 Sep 2023"),
            ("Intel IPP", b"ippicvGetLibVersion"),
            ("FFmpeg", b"avformat_open_input"),
            ("bundled zlib", b" deflate 1.3.2 Copyright 1995-2026"),
        ):
            with self.subTest(label):
                self.assertRegex(content, qualify.FORBIDDEN_CONTENT[label])

    def test_ignores_build_information_text(self):
        for pattern in qualify.FORBIDDEN_CONTENT.values():
            self.assertIsNone(re.search(pattern, BUILD_INFORMATION.encode()))

    def test_compares_versions_as_numbers(self):
        self.assertEqual(qualify.highest("GLIBC", "GLIBC_2.9 GLIBC_2.38 GLIBC_PRIVATE"), "2.38")


class BuildInformation(unittest.TestCase):
    def test_accepts_the_expected_configuration(self):
        self.assertEqual(qualify.build_information_problems(BUILD_INFORMATION), [])

    def test_rejects_other_configurations(self):
        for old, new in (
            ("Orbbec:                      NO", "FFMPEG:                      YES"),
            ("Intel IPP:                   NO", "Intel IPP:                   2026.1.0"),
            ("/usr/lib/x86_64-linux-gnu/libz.so (ver", "zlib (ver"),
            ("imgproc python3", "imgproc dnn python3"),
            ("3rdparty dependencies:", "3rdparty dependencies:       libprotobuf"),
            ("  Video I/O:\n    Orbbec:                      NO\n", ""),
        ):
            with self.subTest(new):
                changed = BUILD_INFORMATION.replace(old, new)
                self.assertNotEqual(changed, BUILD_INFORMATION)
                self.assertNotEqual(qualify.build_information_problems(changed), [])


class Notices(unittest.TestCase):
    def audit(self, name: str, text: str, config: str = "") -> list[str]:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "opencv" / name
            path.parent.mkdir(parents=True)
            path.write_text(text, encoding="utf-8")
            result = notices.audit_compiled_files(Path(directory), [f"opencv/{name}"], config)
        return [item for item in result["problems"] if "was not compiled" not in item]

    def test_accepts_a_listed_holder(self):
        text = "// Copyright (c) 2013 Spotify AB\n// Copyright (C) 2009, Willow Garage Inc.\n"
        self.assertEqual(self.audit("modules/features/3rdparty/annoy/annoylib.h", text), [])

    def test_reports_an_unlisted_holder(self):
        for line in (
            "// Copyright (c) 2013 Spotify AB",
            "// Copyright 2026 Someone New",
            "// (C) Copyright Someone New 2026",
            "// Licensed under the GNU Lesser General Public License",
        ):
            with self.subTest(line):
                self.assertEqual(len(self.audit("modules/core/src/new.cpp", line)), 1)

    def test_reports_code_that_becomes_active(self):
        problems = self.audit("modules/core/src/new.cpp", "", "#define HAVE_PNG\n")
        self.assertEqual(len(problems), 1)
        self.assertIn("HAVE_PNG is on", problems[0])


class BuilderAudit(unittest.TestCase):
    package = "setuptools==59.2.0"
    record = {
        "id": "GHSA-1",
        "aliases": ["CVE-1"],
        "severity": [{"score": "CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:H"}],
    }

    def assess(self, records, recorded=()):
        return audit_builder.assess({self.package: records}, {"findings": list(recorded)})

    def test_reports_recorded_findings_without_failing(self):
        recorded = {"package": self.package, "id": "CVE-1", "severity": "HIGH"}
        duplicate = self.record | {"id": "PYSEC-1"}
        findings, problems = self.assess([self.record, duplicate], [recorded])
        self.assertEqual([item["id"] for item in findings], ["CVE-1"])
        self.assertEqual(problems, [])

    def test_fails_on_new_changed_critical_or_unscored_findings(self):
        recorded = {"package": self.package, "id": "CVE-1", "severity": "HIGH"}
        critical = [{"score": "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"}]
        self.assertEqual(len(self.assess([self.record])[1]), 1)
        self.assertTrue(self.assess([self.record | {"severity": critical}], [recorded])[1])
        self.assertTrue(self.assess([self.record | {"severity": []}], [recorded])[1])


if __name__ == "__main__":
    unittest.main()
