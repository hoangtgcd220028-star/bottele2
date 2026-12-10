#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(id -u) == 0 ]] || { printf '%s\n' 'Cần quyền root để cài timer.' >&2; exit 1; }
docker compose exec -T postgres pg_isready -U bottele -d bottele
project=$(pwd -P)
install -m 0644 /dev/stdin /etc/systemd/system/bottele-backup.service <<UNIT
[Unit]
Description=BotTele PostgreSQL backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$project
ExecStart=$project/scripts/backup.sh
UMask=0077
UNIT
install -m 0644 /dev/stdin /etc/systemd/system/bottele-backup.timer <<'UNIT'
[Unit]
Description=Daily BotTele database backup

[Timer]
OnCalendar=*-*-* 02:15:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now bottele-backup.timer
systemctl start bottele-backup.service
