"""Create the clean environment the wheel is tested in: locked packages plus the wheel."""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from fetch import HERE, create_environment


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel-dir", type=Path, required=True)
    parser.add_argument("--venv", type=Path, required=True)
    parser.add_argument("--python", default=sys.executable)
    args = parser.parse_args()

    create_environment(args.python, HERE / "qualify-requirements.txt", args.venv)
    python = str(args.venv / "bin/python")
    (wheel,) = args.wheel_dir.glob("*.whl")
    subprocess.run(
        ["uv", "pip", "install", "--python", python, "--offline", "--no-deps"]
        + ["--link-mode", "copy", str(wheel)],
        check=True,
    )
    subprocess.run(["uv", "pip", "check", "--python", python], check=True)


if __name__ == "__main__":
    main()
