#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
output=${1:-backups/bottele-$(date -u +%Y%m%dT%H%M%SZ).dump}
tmp=$(mktemp "${output}.XXXXXX")
trap 'rm -f "$tmp"' EXIT
docker compose exec -T postgres pg_dump -U bottele -d bottele --format=custom >"$tmp"
docker compose exec -T postgres pg_restore --list <"$tmp" >/dev/null
ln "$tmp" "$output"
printf '%s\n' "$output"
