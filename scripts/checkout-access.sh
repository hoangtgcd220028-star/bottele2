#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
customer=${1:?Chỉ định Telegram ID của khách đã /start}
[[ "$customer" =~ ^[1-9][0-9]{0,15}$ ]] || exit 1
docker compose exec -T app node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:" + process.env.APP_PORT + "/channel/access", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.SEPAY_CHANNEL_KEY
    },
    body: JSON.stringify({ userId: process.argv[1] })
  });
  const data = await response.json();
  if (!response.ok) {
    process.stderr.write((data.error || "Không tạo được mã truy cập") + "\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
' "$customer"
