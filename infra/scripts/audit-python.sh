#!/bin/sh
# Audit the installed AI worker and the optional evaluation inference dependencies.
# The AI worker is installed from its lock into a temporary environment, and the
# distributions found there are audited. A requirements export would make pip
# resolve again, without uv's exclude-dependencies: other packages, other versions.
# Optional inference fails on HIGH as well as CRITICAL findings.
# Development dependencies are included. A high finding is reported and does
# not fail this gate by itself.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
report="$tmp/report.json"
trap 'rm -rf "$tmp"' EXIT

# Environment switches must not drop the locked dev group.
unset UV_NO_DEV
unset UV_NO_GROUP
unset UV_NO_DEFAULT_GROUPS

UV_PROJECT_ENVIRONMENT="$tmp/environment" uv sync \
  --project "$ROOT/workers/ai-worker" \
  --frozen \
  --all-groups \
  --no-install-project
installed="$(echo "$tmp"/environment/lib/python*/site-packages)"

# audit <evidence name> <--path|--requirement> <subject> [report options]
audit() {
  evidence_name="$1"
  mode="$2"
  subject="$3"
  shift 3
  set +e
  uvx pip-audit \
    "$mode" "$subject" \
    --strict \
    --format json \
    --vulnerability-service osv \
    --progress-spinner off >"$report"
  status=$?
  set -e
  if [ -n "${SUPPLY_CHAIN_EVIDENCE:-}" ]; then
    mkdir -p "$SUPPLY_CHAIN_EVIDENCE"
    cp "$report" "$SUPPLY_CHAIN_EVIDENCE/$evidence_name"
  fi
  python3 "$ROOT/infra/scripts/python_audit_report.py" "$report" "$status" "$@"
}

audit python-audit.json --path "$installed" --installed "$installed"
audit python-evaluation-audit.json --requirement "$ROOT/tools/evaluation/requirements-generation.txt" --reject-high
