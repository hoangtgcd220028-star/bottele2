#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
if [[ -e .env && "${1:-}" != --replace ]]; then
  printf '%s\n' 'File .env đã tồn tại.'
  exit 1
fi
read -rp 'Tên cửa hàng [BotTele]: ' app
read -rsp 'Telegram bot token: ' telegram
printf '\n'
read -rp 'Telegram admin ID (phân cách dấu phẩy): ' admins
read -rp 'Username hỗ trợ (không gồm @): ' support
read -rsp 'Canboso buyer key: ' provider
printf '\n'
read -rp 'Bật SePay [y/N]: ' use_sepay
existing_value() {
  local key=$1 item
  [[ -f .env ]] || return 0
  item=$(sed -n "s/^${key}=//p" .env | tail -n 1)
  item=${item#\'}
  item=${item%\'}
  item=${item#\"}
  item=${item%\"}
  if [[ "$item" == *"'"* || "$item" == *\* ]]; then
    printf 'Kiểm tra lại định dạng của %s trong .env trước khi chạy lại setup.\n' "$key" >&2
    return 1
  fi
  printf '%s' "$item"
}
existing_or_generate() {
  local current
  current=$(existing_value "$1") || return 1
  if [[ -n "$current" ]]; then printf '%s' "$current"; else openssl rand -hex "$2"; fi
}
password=$(existing_or_generate POSTGRES_PASSWORD 24)
cipher_key=$(existing_or_generate ENCRYPTION_KEY 32)
database_url=$(existing_value DATABASE_URL)
if [[ -z "$database_url" ]]; then
  [[ "$password" =~ ^[a-f0-9]+$ ]] || {
    printf '%s\n' 'Giữ nguyên DATABASE_URL đang dùng hoặc nhập URL được mã hóa phù hợp.' >&2
    exit 1
  }
  database_url="postgresql://bottele:$password@postgres:5432/bottele?schema=public"
fi
channel_key=$(existing_value SEPAY_CHANNEL_KEY)
secret=$(existing_value SEPAY_WEBHOOK_SECRET)
bank=
account=
account_name=
public=
mode=main
limit=1000000000
sepay=false
if [[ "$use_sepay" =~ ^[yY]$ ]]; then
  sepay=true
  channel_key=$(existing_or_generate SEPAY_CHANNEL_KEY 32)
  secret=$(existing_or_generate SEPAY_WEBHOOK_SECRET 32)
  read -rp 'Mã ngân hàng VietQR: ' bank
  read -rp 'Số tài khoản ngân hàng hoặc VA: ' account
  read -rp 'Dùng tài khoản ảo (VA) [y/N]: ' use_va
  if [[ "$use_va" =~ ^[yY]$ ]]; then mode=va; fi
  read -rp 'Giới hạn chuyển khoản VND [1000000000]: ' transfer_limit
  limit=${transfer_limit:-1000000000}
  [[ "$limit" =~ ^[1-9][0-9]{0,9}$ ]] && (( limit <= 1000000000 ))
  read -rp 'Tên chủ tài khoản: ' account_name
  read -rp 'URL HTTPS ổn định: ' public
  [[ "$public" == https://* && -n "$bank" && -n "$account" && -n "$account_name" ]]
fi
[[ "$telegram" =~ ^[0-9]+:[A-Za-z0-9_-]+$ && "$admins" =~ ^[0-9]+(,[0-9]+)*$ && "$support" =~ ^[A-Za-z0-9_]{3,32}$ && -n "$provider" ]] || {
  printf '%s\n' 'Token, ID admin, hỗ trợ hoặc Canboso key chưa hợp lệ.'
  exit 1
}
for value in "$app" "$provider" "$bank" "$account" "$account_name" "$public"; do
  if [[ "$value" == *"'"* || "$value" == *\\* ]]; then
    printf '%s\n' 'Giá trị cấu hình không được chứa dấu nháy đơn hoặc gạch chéo ngược.'
    exit 1
  fi
done
temp=$(mktemp .env.setup.XXXXXX)
trap 'rm -f "$temp"' EXIT
cat >"$temp" <<ENV
NODE_ENV=production
APP_NAME='${app:-BotTele}'
APP_PORT=3000
TELEGRAM_BOT_TOKEN='$telegram'
ADMIN_IDS='$admins'
SUPPORT_USERNAME='$support'
CANBOSO_BASE_URL=https://canboso.com
CANBOSO_API_KEY='$provider'
SEPAY_ENABLED=$sepay
SEPAY_WEBHOOK_SECRET='$secret'
SEPAY_CHANNEL_KEY='$channel_key'
SEPAY_BANK_CODE='$bank'
SEPAY_ACCOUNT_MODE=$mode
SEPAY_MAX_TRANSFER=$limit
SEPAY_BANK_ACCOUNT='$account'
SEPAY_ACCOUNT_NAME='$account_name'
PUBLIC_BASE_URL='$public'
POSTGRES_PASSWORD='$password'
DATABASE_URL='$database_url'
REDIS_URL=redis://redis:6379
ENCRYPTION_KEY='$cipher_key'
SUPPLIER_BALANCE_POLL_INTERVAL=20
PRODUCT_SYNC_INTERVAL=300
DELIVERY_RETENTION_DAYS=30
LOG_LEVEL=info
ENV
if [[ -e .env ]]; then
  backup=$(mktemp .env.previous.XXXXXX)
  cat .env >"$backup"
  mv -f "$temp" .env
  printf 'Bản cấu hình cũ được giữ tại %s\n' "$backup"
else
  ln "$temp" .env
fi
printf '%s\n' 'Đã tạo .env với quyền 0600.'
