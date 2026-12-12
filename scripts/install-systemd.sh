#!/usr/bin/env bash
# 一键安装 lottery.service 到 systemd
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "must run as root (sudo $0)" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_FILE="$REPO_DIR/deploy/lottery.service"

# 配置文件放在可写目录里，不在应用目录：
#   · systemd 的 EnvironmentFile= 与 deploy/lottery.service 里的
#     Environment=LOTTERY_ENV_FILE 必须指向同一个文件
#   · 应用目录在 ProtectSystem=strict 下是只读的，而初始化向导第 ① 页
#     要把数据库连接写回这个文件（单文件 ReadWritePaths 不生效，实测 EROFS）
ENV_DIR=/var/lib/lottery
ENV_FILE="$ENV_DIR/lottery.env"

mkdir -p "$ENV_DIR"

# 配置文件必须存在，否则服务起不来：EnvironmentFile= 指向的文件不存在 → 加载失败。
# 缺就从 .env.example 复制一份（权限 600），再让管理员填 SESSION_SECRET 与 MYSQL_*。
if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f "$REPO_DIR/.env.example" ]]; then
    cp "$REPO_DIR/.env.example" "$ENV_FILE"
    echo "created $ENV_FILE (from .env.example)"
    echo "  → 填 SESSION_SECRET（openssl rand -base64 48）与 MYSQL_* 之后再启动服务"
  else
    echo "缺少 $REPO_DIR/.env.example，无法自动生成配置文件" >&2
    exit 1
  fi
fi

# 允许在纯 JS 后端上训练。
#
# 默认生产部署用 `npm ci --omit=optional`（不装 tfjs-node 原生后端）：
# 推理快 5.6 倍、依赖树少 390 MB 与 5 个安装期漏洞，代价是训练慢 3.1 倍。
# 不开这个开关的话，训练脚本会直接拒绝（退出码 2）。
if ! grep -q '^LOTTERY_ALLOW_SLOW_TRAINING=' "$ENV_FILE"; then
  echo "LOTTERY_ALLOW_SLOW_TRAINING=1" >> "$ENV_FILE"
  echo "已在 $ENV_FILE 里打开 LOTTERY_ALLOW_SLOW_TRAINING=1（纯 JS 后端下允许训练）"
fi

# 服务的运行用户是 lottery，配置里全是密钥：
#   · 必须由它自己可写（初始化向导第 ① 页要改 MYSQL_*）
#   · 权限收紧到 600（属主可读写，别人一律不行）
if id lottery >/dev/null 2>&1; then
  chown -R lottery:lottery "$ENV_DIR" 2>/dev/null || true
fi
chmod 600 "$ENV_FILE" 2>/dev/null || true

# CPU 配额按机器核数换算：systemd 的 CPUQuota 以「一个核的 100%」为单位，
# 多核机器上如果只写 90%，Web 服务和训练会一起被限在一个核的九成。
# 目标：给系统留 10% 余量 ⇒ 配额 = 核数 × 90%。
CORES="$(nproc 2>/dev/null || echo 1)"
QUOTA=$(( CORES * 90 ))

cp "$SERVICE_FILE" /etc/systemd/system/lottery.service
# 单元文件不该带可执行位（cp 会沿用源文件的权限位）：
# systemd 会警告 "marked executable. Please remove executable permission bits"。
chmod 644 /etc/systemd/system/lottery.service

# 应用目录：单元模板里写的是默认路径 /opt/lottery，但实际部署目录不一定是它
# （有人装在 /www/lottery、/srv/lottery……）。模板里的三处路径都必须跟着改，
# 否则服务要么起不来（WorkingDirectory 不存在），要么写数据时 EROFS
# （ReadWritePaths 没放开真正的 data 目录）。
#
# 用 sed 全量替换而不是只改 ExecStart —— 漏掉 WorkingDirectory / ReadWritePaths
# 的症状是「服务起来了但一写文件就 EROFS」，比直接起不来更难查。
sed -i "s|/opt/lottery|$REPO_DIR|g" /etc/systemd/system/lottery.service
echo "单元里的应用路径已改成 $REPO_DIR"

# CPU 配额按机器核数换算：systemd 的 CPUQuota 以「一个核的 100%」为单位，
# 多核机器上如果只写 90%，Web 服务和训练会一起被限在一个核的九成。
# 目标：给系统留 10% 余量 ⇒ 配额 = 核数 × 90%。
CORES="$(nproc 2>/dev/null || echo 1)"
QUOTA=$(( CORES * 90 ))
sed -i "s|^CPUQuota=.*|CPUQuota=${QUOTA}%|" /etc/systemd/system/lottery.service

# node 路径：单元里默认写死 /usr/bin/node（apt 装 node 就是这个路径），
# 但用 nvm 装的机器上没有它 → 服务会报 "Command /usr/bin/node is not executable"。
# 这里按当前 shell 里实际的 node 绝对路径改写。
NODE_BIN="$(command -v node || true)"
if [[ -n "$NODE_BIN" && "$NODE_BIN" != "/usr/bin/node" ]]; then
  if [[ ! -x "$NODE_BIN" ]]; then
    echo "警告：$NODE_BIN 对服务用户不可执行，ExecStart 保持 /usr/bin/node" >&2
  else
    sed -i "s|^ExecStart=.*|ExecStart=${NODE_BIN} $REPO_DIR/.next/standalone/server.js|" \
      /etc/systemd/system/lottery.service
    echo "ExecStart 里的 node 路径已改成 $NODE_BIN"
  fi
fi

# 运行期数据目录：模型导入（后台「模型迁移」）与定时备份都要往 <cwd>/data/ 写文件。
# 单元里 ReadWritePaths 放开了它，但目录本身得先存在 —— 不存在时 systemd
# 会因为 ReadWritePaths 指向不存在的路径而直接拒绝启动服务。
mkdir -p "$REPO_DIR/data"
if id lottery >/dev/null 2>&1; then
  chown -R lottery:lottery "$REPO_DIR/data" 2>/dev/null || true
fi

# 端口：单元里固定 6660（dev / nginx upstream / 单元三处一致）。
# 不设的话 standalone 默认 3000，而 3000 常被别的服务占着 → EADDRINUSE。
APP_PORT="$(grep -oP '^Environment=PORT=\K[0-9]+' /etc/systemd/system/lottery.service | head -n1)"
APP_PORT="${APP_PORT:-6660}"

systemctl daemon-reload
systemctl enable lottery.service
echo "installed. CPUQuota=${QUOTA}%（${CORES} 核，留 10% 余量）"
echo "        应用目录=$REPO_DIR · 端口=127.0.0.1:${APP_PORT}"
echo "now:"
echo "  1. 编辑 $ENV_FILE  (SESSION_SECRET, MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE)"
echo "  2. systemctl start lottery.service"
echo "  3. systemctl status lottery.service"
echo
echo "注意：服务起来后不要再手动跑 npm run start —— 端口会撞（EADDRINUSE）。"
echo "     nginx 的 upstream 要与端口一致（deploy/nginx.conf 里是 ${APP_PORT}）。"