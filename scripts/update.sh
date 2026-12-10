#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/backup.sh
docker compose build app
docker compose stop app
docker compose run --rm migrate
docker compose up -d --wait
