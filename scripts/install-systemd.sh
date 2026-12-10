#!/usr/bin/env bash
# 一键安装 lottery.service 到 systemd
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "must run as root (sudo $0)" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_FILE="$REPO_DIR/deploy/lottery.service"

# CPU 配额按机器核数换算：systemd 的 CPUQuota 以「一个核的 100%」为单位，
# 多核机器上如果只写 90%，Web 服务和训练会一起被限在一个核的九成。
# 目标：给系统留 10% 余量 ⇒ 配额 = 核数 × 90%。
CORES="$(nproc 2>/dev/null || echo 1)"
QUOTA=$(( CORES * 90 ))

cp "$SERVICE_FILE" /etc/systemd/system/lottery.service
sed -i "s|^CPUQuota=.*|CPUQuota=${QUOTA}%|" /etc/systemd/system/lottery.service

systemctl daemon-reload
systemctl enable lottery.service
echo "installed. CPUQuota=${QUOTA}%（${CORES} 核，留 10% 余量）"
echo "now:"
echo "  1. cp .env.example /opt/lottery/.env  (set SESSION_SECRET, MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE)"
echo "  2. systemctl start lottery.service"
echo "  3. systemctl status lottery.service"
