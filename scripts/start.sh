#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
test -f .env || { printf '%s\n' 'Chạy scripts/setup.sh trước.' >&2; exit 1; }
docker compose up -d --build --wait
docker compose ps --all
