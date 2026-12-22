#!/usr/bin/env bash
# Trial build without Docker, for development only. It uses the host compiler,
# so the wheel is not the one to promote.
# Usage: local-build.sh <empty output directory> [jobs]
set -euo pipefail

here="$(cd -- "$(dirname -- "$0")" && pwd)"
mkdir -p -- "$1"
out="$(cd -- "$1" && pwd)"
jobs="${2:-2}"
export PYTHONDONTWRITEBYTECODE=1
python="$(uv python find 3.11)"

"$python" "$here/fetch.py" --inputs "$out/inputs" --python "$python"
"$python" "$here/build.py" --inputs "$out/inputs" --work "$out/work" --out "$out/wheel" \
  --jobs "$jobs" --allow-toolchain-mismatch
"$python" "$here/make_runtime.py" --wheel-dir "$out/wheel" --venv "$out/runtime" --python "$python"
"$out/runtime/bin/python" -I "$here/probe.py" > "$out/probe.json"
"$python" "$here/qualify.py" --wheel-dir "$out/wheel" --probe "$out/probe.json" \
  --report "$out/qualification.json" --host-runtime
"$python" "$here/sbom.py" --wheel-dir "$out/wheel" --report "$out/qualification.json" \
  --commit "$(git -C "$here" rev-parse HEAD)" --out "$out/sbom.cdx.json"
