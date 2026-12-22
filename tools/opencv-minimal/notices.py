"""Third-party notices for the minimal OpenCV wheel.

components.json lists every third-party part compiled into the wheel. The notice
text is copied from the pinned sources, so an upgrade that moves or changes a
licence header is caught when the generated file no longer matches.

`audit_compiled_files` works the other way round: it reads the copyright lines of
every file the compiler opened and reports any holder that is not listed.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
NOTICE_FILE = HERE / "THIRD_PARTY_NOTICES.txt"
RULE = "=" * 78

COPYRIGHT_LINE = re.compile(
    r"copyright\b.*\b(?:19|20)\d\d"
    r"|copyright\s*(?:\(c\)|©)\s*\S"
    r"|\(c\)\s*(?:19|20)\d\d"
    r"|\b(?:L|A)?GPL\b"
    r"|GNU (?:Lesser |Affero |Library )?General Public",
    re.IGNORECASE,
)


def load_components() -> dict:
    return json.loads((HERE / "components.json").read_text(encoding="utf-8"))


def read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").splitlines()


def holder_lines(source: Path, holders: list[str]) -> list[str]:
    """OpenCV's own copyright lines, once per holder and wording."""
    known = re.compile("|".join(holders))
    found: set[str] = set()
    for module in ("core", "features", "flann", "geometry", "imgcodecs", "imgproc", "videoio"):
        for path in sorted((source / "opencv" / "modules" / module).rglob("*.[ch]pp")):
            for line in read_lines(path):
                if COPYRIGHT_LINE.search(line) and known.search(line):
                    found.add(re.sub(r"\s+", " ", line).strip(" */"))
    return sorted(found)


def generate(source: Path, numpy_license: Path) -> str:
    data = load_components()
    parts = [
        "Third-party notices for the EditAgent minimal build of opencv-python-headless",
        "",
        "This wheel was built from the unmodified OpenCV sources in the PyPI source",
        "distribution, with a reduced set of modules. It replaces the notice file of",
        "that distribution, which describes libraries this wheel does not contain.",
        "",
        "The texts below are copied, comment marks included, from the sources that were",
        "compiled.",
        "",
        "Contents:",
        *[f"  {c['name']} ({c['license']})" for c in data["components"]],
    ]
    for component in data["components"]:
        version = component.get("version")
        parts += ["", RULE, component["name"] + (f" {version}" if version else "")]
        parts += [f"License: {component['license']}"]
        if component.get("note"):
            parts += [component["note"]]
        parts += [RULE, ""]
        blocks = []
        for text in component["text"]:
            root = text.get("root", "opencv")
            path = {
                "opencv": source / "opencv" / text["file"],
                "sdist": source / text["file"],
                "recipe": HERE / text["file"],
                "numpy": numpy_license,
            }[root]
            lines = read_lines(path)
            if "lines" in text:
                first, last = text["lines"]
                lines = lines[first - 1 : last]
            blocks.append("\n".join(line.rstrip() for line in lines).strip("\n"))
        if component.get("listHolders"):
            listed = holder_lines(source, data["opencvHolders"])
            blocks.append("Copyright lines in the OpenCV sources:\n\n" + "\n".join(listed))
        parts.append("\n\n".join(blocks))
    return "\n".join(parts) + "\n"


def audit_compiled_files(source: Path, compiled: list[str], config: str) -> dict:
    """Match every copyright line in the compiled files to a listed component."""
    data = load_components()
    opencv = source / "opencv"
    names = sorted({f.removeprefix("opencv/") for f in compiled if f.startswith("opencv/")})
    problems: list[str] = []

    for component in data["components"]:
        for pattern in component["files"]:
            if not fnmatch.filter(names, pattern):
                problems.append(f"{component['id']}: {pattern} was not compiled")
    for entry in data["inactive"]:
        if re.search(rf"^\s*#\s*define\s+{entry['macro']}\b", config, re.MULTILINE):
            problems.append(f"{entry['file']}: {entry['macro']} is on, so it needs a notice")

    copyright_lines = 0
    for name in names:
        allowed = list(data["opencvHolders"])
        for component in data["components"]:
            if any(fnmatch.fnmatch(name, pattern) for pattern in component["files"]):
                allowed += component["holders"]
        for entry in data["inactive"]:
            if entry["file"] == name:
                allowed += entry["holders"]
        known = re.compile("|".join(allowed))
        for number, line in enumerate(read_lines(opencv / name), 1):
            if COPYRIGHT_LINE.search(line):
                copyright_lines += 1
                if not known.search(line):
                    problems.append(f"{name}:{number}: unlisted: {line.strip()[:160]}")
    return {
        "compiledOpencvFiles": len(names),
        "copyrightLines": copyright_lines,
        "problems": problems,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Write or check THIRD_PARTY_NOTICES.txt")
    parser.add_argument("action", choices=["write", "check"])
    parser.add_argument("--source", type=Path, required=True, help="unpacked sdist")
    parser.add_argument("--numpy-license", type=Path, required=True)
    args = parser.parse_args()
    text = generate(args.source, args.numpy_license)
    if args.action == "write":
        NOTICE_FILE.write_text(text, encoding="utf-8")
        return 0
    if NOTICE_FILE.read_text(encoding="utf-8") != text:
        print("THIRD_PARTY_NOTICES.txt does not match the pinned sources", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
