#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
test_dir=$(mktemp -d)
export BOTTELE_ENV_FILE="$test_dir/env"
project="bottele-test-$(openssl rand -hex 4)"
export COMPOSE_PROJECT_NAME="$project"
export BOTTELE_IMAGE="$project-image"
export COMPOSE_ENV_FILES="$BOTTELE_ENV_FILE"
export COMPOSE_FILE=docker-compose.yml:test/compose.mock.yml
cleanup() {
  docker compose down --volumes --remove-orphans
  docker image rm "$BOTTELE_IMAGE" >/dev/null 2>&1 || true
  rm -f "$test_dir/env" "$test_dir/check.dump"
  rmdir "$test_dir"
}
trap cleanup EXIT
cat >"$BOTTELE_ENV_FILE" <<'ENV'
NODE_ENV=test
APP_NAME=BotTele Test
APP_PORT=13000
TELEGRAM_BOT_TOKEN=1234:testtoken
ADMIN_IDS=99
SUPPORT_USERNAME=bot_support
CANBOSO_BASE_URL=http://mock:8181
CANBOSO_API_KEY=mock-key
SEPAY_ENABLED=true
SEPAY_WEBHOOK_SECRET=mock-key-not-a-live-secret
SEPAY_CHANNEL_KEY=mock-channel-test-not-a-live-credential
SEPAY_BANK_CODE=MB
SEPAY_BANK_ACCOUNT=11112222
SEPAY_ACCOUNT_NAME=MOCK ACCOUNT
POSTGRES_PASSWORD=mockdbtest
DATABASE_URL=postgresql://bottele:mockdbtest@postgres:5432/bottele?schema=public
REDIS_URL=redis://redis:6379
ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
PUBLIC_BASE_URL=http://127.0.0.1:13000
TELEGRAM_TEST_API_ROOT=http://mock:8181
SUPPLIER_BALANCE_POLL_INTERVAL=5
ENV
docker compose build app
docker compose up -d --wait postgres redis
docker compose run --rm migrate
docker compose run --rm --no-deps app node --test dist/test/integration.test.js
docker compose up -d --wait app
curl -fsS http://127.0.0.1:13000/health
docker compose restart app
docker compose up -d --wait app
curl -fsS http://127.0.0.1:13000/health
./scripts/backup.sh "$test_dir/check.dump"
./scripts/restore.sh "$test_dir/check.dump" bottele_restore_test
