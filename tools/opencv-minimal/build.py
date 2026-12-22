"""Compile the minimal OpenCV wheel, offline, from inputs prepared by fetch.py."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import tarfile
import time
from pathlib import Path

import notices

HERE = Path(__file__).resolve().parent
DEAD_PROXY = "http://127.0.0.1:9"


def sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def output(*command: str, env: dict | None = None) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True, env=env).stdout


def first_version(text: str) -> str:
    match = re.search(r"\d+(?:\.\d+)+", text)
    if not match:
        raise SystemExit(f"no version in {text[:80]!r}")
    return match[0]


def toolchain_versions(venv: Path, env: dict) -> dict:
    listed = json.loads(
        output("uv", "pip", "list", "--format=json", "--python", str(venv / "bin/python"), env=env)
    )
    packages = {item["name"]: item["version"] for item in listed}
    header = Path("/usr/include/zlib.h").read_text(encoding="utf-8", errors="replace")
    return {
        "python": output(
            str(venv / "bin/python"), "-c", "import platform as p;print(p.python_version())"
        ).strip(),
        "uv": first_version(output("uv", "--version")),
        "gcc": output("gcc", "-dumpfullversion").strip(),
        "binutils": re.findall(r"\d+(?:\.\d+)+", output("ld", "--version").splitlines()[0])[-1],
        "glibc": platform.libc_ver()[1],
        "zlib": first_version(re.search(r'ZLIB_VERSION "([^"]+)"', header)[1]),
        "cmake": packages["cmake"],
        "ninja": packages["ninja"],
        "setuptools": packages["setuptools"],
        "buildPackages": packages,
    }


def compiled_files(ninja: Path, build_dir: Path, source: Path) -> list[str]:
    """Every source and header under `source` that the compiler opened."""
    found = set()
    for line in output(str(ninja), "-C", str(build_dir), "-t", "deps").splitlines():
        if line.startswith("    "):
            path = Path(line.strip())
            if path.is_relative_to(source) and not path.is_relative_to(build_dir):
                found.add(path.relative_to(source).as_posix())
    return sorted(found)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True, help="empty scratch directory")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument(
        "--allow-toolchain-mismatch",
        action="store_true",
        help="for local trials only; the build record marks the wheel as not promotable",
    )
    args = parser.parse_args()
    recipe = json.loads((HERE / "recipe.json").read_text(encoding="utf-8"))
    cmake_args = (HERE / "cmake-args.txt").read_text(encoding="utf-8").split()

    venv = args.inputs.resolve() / "venv"
    sdist = args.inputs.resolve() / recipe["sdist"]["url"].rsplit("/", 1)[1]
    if sha256(sdist) != recipe["sdist"]["sha256"]:
        raise SystemExit("the sdist does not match the pinned SHA-256")

    args.work.mkdir(parents=True, exist_ok=True)
    work = args.work.resolve()
    if any(work.iterdir()):
        raise SystemExit(f"{work} is not empty")
    args.out.mkdir(parents=True, exist_ok=True)
    (work / "home").mkdir()

    # A fresh environment: nothing from the caller, so no credentials reach the build.
    env = {
        "PATH": f"{venv / 'bin'}:{os.environ['PATH']}",
        "HOME": str(work / "home"),
        "LANG": "C.UTF-8",
        "TZ": "UTC",
        "UV_CACHE_DIR": str(work / "uv-cache"),
        "UV_OFFLINE": "1",
        "UV_NO_CONFIG": "1",
        "UV_PYTHON_DOWNLOADS": "never",
        "http_proxy": DEAD_PROXY,
        "https_proxy": DEAD_PROXY,
        "ENABLE_HEADLESS": "1",
        "CMAKE_ARGS": " ".join(cmake_args),
        "CMAKE_BUILD_PARALLEL_LEVEL": str(args.jobs),
        "SOURCE_DATE_EPOCH": str(recipe["sourceDateEpoch"]),
        "PYTHONHASHSEED": "0",
    }

    versions = toolchain_versions(venv, env)
    mismatches = [
        f"{name}: recipe {expected}, found {versions[name]}"
        for name, expected in recipe["toolchain"].items()
        if versions[name] != expected
    ]
    if mismatches and not args.allow_toolchain_mismatch:
        raise SystemExit("toolchain differs from recipe.json:\n" + "\n".join(mismatches))

    with tarfile.open(sdist) as archive:
        archive.extractall(work, filter="data")
    source = work / sdist.name.removesuffix(".tar.gz")

    numpy_license = next(venv.glob("lib/python*/site-packages/numpy-*.dist-info/LICENSE.txt"))
    if notices.generate(source, numpy_license) != notices.NOTICE_FILE.read_text(encoding="utf-8"):
        raise SystemExit("THIRD_PARTY_NOTICES.txt does not match the pinned sources")
    shutil.copyfile(notices.NOTICE_FILE, source / "LICENSE-3RD-PARTY.txt")

    started = time.monotonic()
    subprocess.run(
        ["uv", "build", "--wheel", str(source), "--out-dir", str(args.out.resolve())]
        + ["--no-build-isolation", "--python", str(venv / "bin/python")],
        check=True,
        env=env,
    )
    seconds = round(time.monotonic() - started)

    build_dir = next(source.glob("build/temp.*/_skbuild"))
    downloads = [
        line
        for line in (build_dir / "CMakeDownloadLog.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#use_cache")
    ]
    if downloads:
        raise SystemExit("OpenCV tried to download files:\n" + "\n".join(downloads))
    compiled = compiled_files(venv / "bin/ninja", build_dir, source)
    config = (build_dir / "cvconfig.h").read_text(encoding="utf-8")

    (wheel,) = args.out.glob("*.whl")
    record = {
        "wheel": {"file": wheel.name, "sha256": sha256(wheel), "size": wheel.stat().st_size},
        "sdistSha256": recipe["sdist"]["sha256"],
        "cmakeArgs": cmake_args,
        "toolchain": versions,
        "toolchainMismatches": mismatches,
        "buildSeconds": seconds,
        "jobs": args.jobs,
        "notices": notices.audit_compiled_files(source, compiled, config),
        "bundledZlibFiles": [f for f in compiled if f.startswith("opencv/3rdparty/zlib")],
    }
    text = json.dumps(record, indent=2, sort_keys=True) + "\n"
    (args.out / "build-record.json").write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
