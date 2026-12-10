#!/usr/bin/env bash
# 一键安装 lottery.service 到 systemd
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "must run as root (sudo $0)" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_FILE="$REPO_DIR/deploy/lottery.service"
ENV_FILE="$REPO_DIR/.env"

# .env 必须存在，否则服务起不来（两种原因）：
#   · EnvironmentFile=/opt/lottery/.env 指向的文件不存在 → 加载环境变量失败
#   · ReadWritePaths=/opt/lottery/.env 指向的文件不存在 → systemd 设挂载命名空间失败
# 缺就从 .env.example 复制一份（权限 600），再让管理员填 SESSION_SECRET 与 MYSQL_*。
if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f "$REPO_DIR/.env.example" ]]; then
    cp "$REPO_DIR/.env.example" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    echo "created $ENV_FILE (from .env.example, chmod 600)"
    echo "  → 填 SESSION_SECRET（openssl rand -base64 48）与 MYSQL_* 之后再启动服务"
  else
    echo "缺少 $REPO_DIR/.env.example，无法自动生成 .env" >&2
    exit 1
  fi
fi
chmod 600 "$ENV_FILE" 2>/dev/null || true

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
echo "  1. 编辑 $ENV_FILE  (SESSION_SECRET, MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE)"
echo "  2. systemctl start lottery.service"
echo "  3. systemctl status lottery.service"
