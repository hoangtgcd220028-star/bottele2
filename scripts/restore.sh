#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
backup=${1:?Chỉ định file backup}
target=${2:?Chỉ định tên database mới dạng bottele_restore_YYYYMMDD}
[[ "$target" =~ ^bottele_restore_[a-z0-9_]+$ ]] || {
  printf '%s\n' 'Chỉ khôi phục vào database mới tên bottele_restore_…' >&2
  exit 1
}
test -s "$backup"
docker compose exec -T postgres pg_restore --list <"$backup" >/dev/null
docker compose exec -T postgres createdb -U bottele "$target"
docker compose exec -T postgres pg_restore -U bottele --exit-on-error --single-transaction --no-owner -d "$target" <"$backup"
docker compose exec -T postgres psql -U bottele -d "$target" -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM wallet_ledger'
