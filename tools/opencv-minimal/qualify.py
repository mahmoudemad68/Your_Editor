"""Decide whether a built wheel meets the recipe. Writes JSON, exits 1 on any failure.

Reads the wheel itself, build-record.json from build.py and the facts from probe.py.
Needs readelf and nm.
"""

from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import io
import json
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import notices

HERE = Path(__file__).resolve().parent
EXTENSION = "cv2/cv2.abi3.so"

# Exact set. libz is the system library; the others are the C and C++ runtimes.
NEEDED = {
    "ld-linux-x86-64.so.2",
    "libc.so.6",
    "libgcc_s.so.1",
    "libm.so.6",
    "libstdc++.so.6",
    "libz.so.1",
}
MODULES = {"core", "features", "flann", "geometry", "imgcodecs", "imgproc", "python3", "videoio"}
VIDEO_BACKENDS = ["CV_IMAGES", "CV_MJPEG"]
FORBIDDEN_CONTENT = {
    "OpenSSL": rb"OpenSSL \d\S*|SSL_CTX\w*|SSL_library\w*|EVP_\w+|X509_\w*|libssl|libcrypto",
    "Intel IPP": rb"ippicv\w*|ipp[is][A-Z][a-z]\w+|Intel\(R\) IPP",
    "FFmpeg": rb"libav(?:codec|format|util|filter|device)|libsw(?:scale|resample)"
    rb"|(?:avcodec|avformat|avutil|swscale|swr)_[a-z]\w*|Lav[fc]\d",
    "bundled zlib": rb"(?:de|in)flate \d+\.\d\S*",
}
FORBIDDEN_IMPORTS = re.compile(
    r"^(?:socket|connect|getaddrinfo|dlopen|dlsym|system|popen|fork|vfork|posix_spawnp?"
    r"|exec[vl]p?e?|SSL_\w+|EVP_\w+|avcodec_\w+|avformat_\w+|ippi\w+|ipps\w+)$"
)
BUILD_TOOLS = re.compile(
    r"(?:^|/)(?:setuptools|pkg_resources|_distutils_hack|skbuild|scikit_build\w*|cmake|ninja|pip)(?:[-/.]|$)"
)
RUNTIME_PACKAGES = {
    "click",
    "numpy",
    "opencv-python-headless",
    "platformdirs",
    "scenedetect-headless",
    "tqdm",
}


class Report:
    def __init__(self) -> None:
        self.checks: list[dict] = []

    def check(self, name: str, problems: list[str], facts: object = None) -> None:
        self.checks.append(
            {"name": name, "status": "fail" if problems else "pass", "problems": problems}
            | ({"facts": facts} if facts is not None else {})
        )

    def not_run(self, name: str, reason: str) -> None:
        self.checks.append({"name": name, "status": "not_run", "reason": reason})


def tool(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout


def version_key(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("."))


def highest(prefix: str, text: str) -> str:
    found = set(re.findall(rf"\b{prefix}_(\d+(?:\.\d+)+)\b", text))
    return max(found, key=version_key, default="0")


def difference(label: str, actual: set, expected: set) -> list[str]:
    problems = [f"unexpected {label}: {item}" for item in sorted(actual - expected)]
    return problems + [f"missing {label}: {item}" for item in sorted(expected - actual)]


def dynamic_section(text: str) -> tuple[set[str], list[str]]:
    needed = set(re.findall(r"\(NEEDED\).*\[(.+)\]", text))
    paths = re.findall(r"\((?:RPATH|RUNPATH)\).*\[(.*)\]", text)
    return needed, paths


def check_archive(report: Report, archive: zipfile.ZipFile) -> None:
    names = [name for name in archive.namelist() if not name.endswith("/")]
    info = next(name.split("/")[0] for name in names if name.endswith(".dist-info/RECORD"))
    problems = []
    listed = set()
    for name, digest, _size in csv.reader(io.StringIO(archive.read(f"{info}/RECORD").decode())):
        listed.add(name)
        if name == f"{info}/RECORD":
            continue
        raw = hashlib.sha256(archive.read(name)).digest()
        if digest != "sha256=" + base64.urlsafe_b64encode(raw).rstrip(b"=").decode():
            problems.append(f"RECORD hash differs: {name}")
    problems += difference("RECORD entry", listed, set(names))
    report.check("wheel RECORD matches its files", problems)

    problems = [f"build tool in the wheel: {name}" for name in names if BUILD_TOOLS.search(name)]
    problems += [f"file outside cv2: {n}" for n in names if n.split("/")[0] not in ("cv2", info)]
    native = [name for name in names if archive.read(name)[:4] in (b"\x7fELF", b"!<ar")]
    problems += difference("native file", set(native), {EXTENSION})
    metadata = archive.read(f"{info}/METADATA").decode()
    requires = re.findall(r"^Requires-Dist: ([\w.-]+)", metadata, re.MULTILINE)
    problems += difference("dependency", set(requires), {"numpy"})
    report.check("no compiler, setuptools or extra native file in the wheel", problems, len(names))

    expected = notices.NOTICE_FILE.read_bytes()
    problems = [
        f"{folder}/LICENSE-3RD-PARTY.txt is not the recipe's notice file"
        for folder in ("cv2", info)
        if f"{folder}/LICENSE-3RD-PARTY.txt" not in names
        or archive.read(f"{folder}/LICENSE-3RD-PARTY.txt") != expected
    ]
    if "cv2/LICENSE.txt" not in names:
        problems.append("cv2/LICENSE.txt is missing")
    text = expected.decode()
    components = notices.load_components()["components"]
    problems += [f"no notice for {c['name']}" for c in components if f"\n{c['name']}" not in text]
    report.check("corrected notices are in the wheel", problems, [c["id"] for c in components])


def check_binary(report: Report, extension: Path, recipe: dict) -> dict:
    needed, search_paths = dynamic_section(tool("readelf", "-dW", str(extension)))
    report.check("dynamic dependencies", difference("library", needed, NEEDED), sorted(needed))
    report.check("no RPATH or RUNPATH", [f"search path: {p}" for p in search_paths])

    versions = tool("readelf", "-VW", str(extension))
    glibc = highest("GLIBC", versions)
    limit = recipe["target"]["maxGlibc"]
    problems = []
    if version_key(glibc) > version_key(limit):
        problems.append(f"needs glibc {glibc}, the target has {limit}")
    facts = {"glibc": glibc, "glibcxx": highest("GLIBCXX", versions)}
    report.check("glibc floor", problems, facts)

    segments = tool("readelf", "-lW", str(extension))
    problems = []
    if re.search(r"GNU_STACK.*\bRWE\b", segments):
        problems.append("the stack is executable")
    if "GNU_RELRO" not in segments:
        problems.append("no RELRO segment")
    report.check("binary hardening", problems)

    content = extension.read_bytes()
    problems = []
    for label, pattern in FORBIDDEN_CONTENT.items():
        found = sorted({match.decode("latin-1") for match in re.findall(pattern, content)})
        if found:
            problems.append(f"{label}: {', '.join(found[:5])}")
    report.check("no OpenSSL, IPP, FFmpeg or bundled zlib content", problems)

    symbols = tool("nm", "-D", "--undefined-only", str(extension)).split()
    imports = {symbol.split("@")[0] for symbol in symbols}
    problems = sorted(name for name in imports if FORBIDDEN_IMPORTS.match(name))
    report.check("no network, loader or process imports", problems)
    return {"needed": sorted(needed), **facts}


def section(information: str, title: str) -> dict[str, str]:
    """The entries indented below `title` in cv2.getBuildInformation()."""
    match = re.search(rf"^  {re.escape(title)}:(.*)\n((?:    .*\n)*)", information, re.MULTILINE)
    if not match:
        return {}
    entries = re.findall(r"^    (\S[^:\n]*):[ ]*(.*)$", match[2], re.MULTILINE)
    return {"": match[1].strip()} | {key: value.strip() for key, value in entries}


def build_information_problems(information: str) -> list[str]:
    modules = section(information, "OpenCV modules")
    problems = difference("module", set(modules.get("To be built", "").split()), MODULES)
    if modules.get("Non-free algorithms") != "NO":
        problems.append("non-free algorithms are on")
    for title in ("Video I/O", "Media I/O", "Other third-party libraries"):
        entries = section(information, title)
        if not entries:
            problems.append(f"no '{title}' section")
        for key, value in entries.items():
            if key == "ZLib":
                if not re.match(r"/usr/lib/\S+/libz\.so \(ver ", value):
                    problems.append(f"zlib is not the system library: {value}")
            elif key and not re.match(r"NO\b", value):
                problems.append(f"{title}: {key} is {value}")
    if section(information, "Parallel framework").get("") != "pthreads":
        problems.append("the parallel framework is not pthreads")
    bundled = re.search(r"3rdparty dependencies:[ ]*(.*)", information)
    if not bundled or bundled[1].strip():
        problems.append(f"3rdparty dependencies: {bundled[1] if bundled else 'not reported'}")
    return problems


def check_runtime(report: Report, probe: dict, recipe: dict, host_runtime: bool) -> None:
    problems = build_information_problems(probe["buildInformation"])
    if probe["videoBackends"] != VIDEO_BACKENDS:
        problems.append(f"video backends: {probe['videoBackends']}")
    if probe["encoders"] != ["bmp"]:
        problems.append(f"image encoders: {probe['encoders']}")
    facts = {"videoBackends": probe["videoBackends"], "encoders": probe["encoders"]}
    report.check("OpenCV build information and backends", problems, facts)

    problems = []
    if probe["cv2"] != recipe["upstreamVersion"]:
        problems.append(f"cv2 reports {probe['cv2']}")
    if "/site-packages/cv2/" not in f"/{probe['cv2File']}":
        problems.append(f"cv2 came from {probe['cv2File']}")
    for key in ("contentDetectorCuts", "adaptiveDetectorCuts"):
        if probe[key] != probe["expectedCuts"]:
            problems.append(f"{key}: {probe[key]}, expected {probe['expectedCuts']}")
    facts = {
        key: probe[key]
        for key in ("scenedetect", "expectedCuts", "contentDetectorCuts", "adaptiveDetectorCuts")
    }
    report.check("PySceneDetect finds the known cuts", problems, facts)

    names = {item.split("==")[0] for item in probe["distributions"]}
    problems = difference("package", names, RUNTIME_PACKAGES)
    report.check("runtime packages", problems, probe["distributions"])

    name = "runtime image has no compiler and matches the target glibc"
    if host_runtime:
        report.not_run(name, "the probe ran on a development host, not in the runtime image")
        return
    problems = [f"on PATH: {item}" for item in probe["compilersOnPath"]]
    if probe["glibc"] != recipe["target"]["maxGlibc"]:
        problems.append(f"runtime glibc is {probe['glibc']}")
    facts = {key: probe[key] for key in ("glibc", "python", "loadedLibraries")}
    report.check(name, problems, facts)


def check_build_record(report: Report, record: dict, wheel_sha256: str, recipe: dict) -> None:
    problems = []
    if record["wheel"]["sha256"] != wheel_sha256:
        problems.append("the wheel is not the one build.py produced")
    if record["sdistSha256"] != recipe["sdist"]["sha256"]:
        problems.append("built from a different sdist")
    if record["cmakeArgs"] != (HERE / "cmake-args.txt").read_text(encoding="utf-8").split():
        problems.append("built with different CMake arguments")
    if record["bundledZlibFiles"]:
        problems.append("OpenCV compiled its own zlib")
    report.check("built from the pinned inputs", problems)
    facts = {key: value for key, value in record["notices"].items() if key != "problems"}
    report.check(
        "every compiled third-party file has a notice", record["notices"]["problems"], facts
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel-dir", type=Path, required=True)
    parser.add_argument("--probe", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--host-runtime", action="store_true", help="probe.py ran outside Docker")
    args = parser.parse_args()

    recipe = json.loads((HERE / "recipe.json").read_text(encoding="utf-8"))
    record = json.loads((args.wheel_dir / "build-record.json").read_text(encoding="utf-8"))
    (wheel,) = args.wheel_dir.glob("*.whl")
    wheel_sha256 = hashlib.sha256(wheel.read_bytes()).hexdigest()

    report = Report()
    check_build_record(report, record, wheel_sha256, recipe)
    with zipfile.ZipFile(wheel) as archive, tempfile.TemporaryDirectory() as scratch:
        check_archive(report, archive)
        installed = sum(item.file_size for item in archive.infolist())
        sizes = {"wheelBytes": wheel.stat().st_size, "installedBytes": installed}
        limits = recipe["limits"]
        problems = [
            f"{key} is {size}, limit {limits[key]}"
            for key, size in sizes.items()
            if size > limits[key]
        ]
        report.check("size", problems, sizes)
        binary = check_binary(report, Path(archive.extract(EXTENSION, scratch)), recipe)
    probe = json.loads(args.probe.read_text(encoding="utf-8"))
    check_runtime(report, probe, recipe, args.host_runtime)

    failed = [item["name"] for item in report.checks if item["status"] == "fail"]
    not_run = [item["name"] for item in report.checks if item["status"] == "not_run"]
    result = {
        "result": "fail" if failed else "pass",
        "failed": failed,
        "notRun": not_run,
        "pinnedToolchain": not record["toolchainMismatches"],
        "wheel": {"file": wheel.name, "sha256": wheel_sha256, **sizes, **binary},
        "checks": report.checks,
    }
    args.report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    for item in report.checks:
        print(f"{item['status']:8} {item['name']}")
        for problem in item.get("problems", []):
            print(f"         - {problem}")
    print(f"result: {result['result']}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
