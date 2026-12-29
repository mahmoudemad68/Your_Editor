#!/bin/sh
# Create the Grafana administrator password once, outside Git. An existing file is kept.
# A new directory is 0700. The file is world-readable inside it, because Compose mounts it
# with its host mode and Grafana runs as another user (472).
set -eu

root="$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)"
file="${GRAFANA_ADMIN_PASSWORD_FILE:-$root/.local/observability/grafana-admin-password}"

if [ -s "$file" ]; then
  echo "Grafana administrator password exists: $file"
  exit 0
fi

dir="$(dirname "$file")"
if [ ! -d "$dir" ]; then
  mkdir -p "$dir"
  chmod 700 "$dir"
fi
umask 077
stage="$(mktemp "$dir/.password.XXXXXX")"
trap 'rm -f "$stage"' EXIT
openssl rand -hex 24 | tr -d '\n' >"$stage"
chmod 444 "$stage"
mv "$stage" "$file"
trap - EXIT
echo "Grafana administrator password written: $file"
