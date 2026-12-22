"""Download the pinned build inputs. This is the only step that needs a network."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


def sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def fetch_sdist(recipe: dict, destination: Path) -> Path:
    pin = recipe["sdist"]
    path = destination / pin["url"].rsplit("/", 1)[1]
    if not path.exists():
        partial = path.with_suffix(".part")
        with urllib.request.urlopen(pin["url"], timeout=120) as response:
            partial.write_bytes(response.read(pin["size"] + 1))
        partial.rename(path)
    if path.stat().st_size != pin["size"] or sha256(path) != pin["sha256"]:
        path.unlink()
        raise SystemExit(f"{path.name} does not match the pinned size and SHA-256")
    return path


def create_environment(python: str, requirements: Path, venv: Path) -> None:
    subprocess.run(["uv", "venv", "--quiet", "--python", python, str(venv)], check=True)
    subprocess.run(
        ["uv", "pip", "sync", "--python", str(venv / "bin/python"), "--require-hashes"]
        + ["--only-binary", ":all:", "--link-mode", "copy", str(requirements)],
        check=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--python", default=sys.executable)
    args = parser.parse_args()
    recipe = json.loads((HERE / "recipe.json").read_text(encoding="utf-8"))

    args.inputs.mkdir(parents=True, exist_ok=True)
    print(fetch_sdist(recipe, args.inputs))
    create_environment(args.python, HERE / "build-requirements.txt", args.inputs / "venv")


if __name__ == "__main__":
    main()
