#!/usr/bin/env bash
# 一键安装 lottery.service 到 systemd
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "must run as root (sudo $0)" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_FILE="$REPO_DIR/deploy/lottery.service"

cp "$SERVICE_FILE" /etc/systemd/system/lottery.service
systemctl daemon-reload
systemctl enable lottery.service
echo "installed. now:"
echo "  1. cp .env.example /opt/lottery/.env  (set SESSION_SECRET, MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE)"
echo "  2. systemctl start lottery.service"
echo "  3. systemctl status lottery.service"
