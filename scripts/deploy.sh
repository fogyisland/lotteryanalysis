#!/usr/bin/env bash
# 服务器部署一条龙：解包 → 构建 → 拷 static → 自检 → 重启 → 复检。
#
# 为什么要有这个脚本：
#   部署步骤一多，就一定会漏 —— 现场就漏过两次：
#     ① 漏了 `cp -r .next/static .next/standalone/.next/`
#        → standalone 默认不含 .next/static（官方文档）→ 每个 JS chunk 都取不到
#        → 整站 ChunkLoadError 白屏，而报错完全看不出是「少拷了 static」；
#     ② 漏了 `rm -rf .next` → 新旧构建混在一起，chunk 随机 404。
#   这个脚本把正确顺序固化下来，并且**每一步都有检查**，任何一步不过就回滚。
#
# 用法（服务器上，以 root 运行；构建以 lottery 用户跑）：
#   sudo bash scripts/deploy.sh /www/lottery/lottery-up-20261215.tar.gz
#   # 代码已经解到应用目录时，只重建 + 自检 + 重启：
#   sudo bash scripts/deploy.sh
#
# 环境变量：
#   APP_DIR=/www/lottery        应用目录
#   SERVICE=lottery             systemd 服务名
#   CONFIG_FILE=...              配置文件（默认自动找 /var/lib/lottery/lottery.env 或 $APP_DIR/.env）
#   KEEP_BACKUP=1               保留 .next.prev（回滚用）

set -uo pipefail

APP_DIR="${APP_DIR:-/www/lottery}"
SERVICE="${SERVICE:-lottery}"
TARBALL="${1:-}"
CONFIG_FILE="${CONFIG_FILE:-}"
RUN_USER="${RUN_USER:-lottery}"

log()  { printf '\033[1;36m[deploy]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[OK]\033[0m   %s\n' "$*"; }
warn() { printf '\033[1;33m[WARN]\033[0m %s\n' "$*"; }
bad()  { printf '\033[1;31m[FAIL]\033[0m %s\n' "$*"; }

# 以 RUN_USER 执行（脚本多半由 root 跑）
as_user() {
  if [ "$(id -u)" = "0" ]; then
    sudo -u "$RUN_USER" "$@"
  else
    "$@"
  fi
}

# 回滚：把上一次构建换回来，重新拉起服务
rollback() {
  bad "部署失败 → 回滚到上一个构建"
  if [ -d "$APP_DIR/.next.prev" ]; then
    rm -rf "$APP_DIR/.next"
    mv "$APP_DIR/.next.prev" "$APP_DIR/.next"
    ok "已恢复 .next.prev"
  else
    warn "没有 .next.prev 可回滚（首次部署？）"
  fi
  systemctl start "$SERVICE" 2>/dev/null || true
  sleep 2
  systemctl is-active --quiet "$SERVICE" \
    && ok "服务已用旧构建重新拉起" \
    || bad "服务没能拉起 —— 请人工介入（journalctl -u $SERVICE -n 50）"
  exit 1
}

# ---------------------------------------------------------------- 0. 前置检查
printf '\n=== 部署（%s）===\n\n' "$APP_DIR"

[ -d "$APP_DIR" ] || { bad "应用目录不存在：$APP_DIR"; exit 1; }
cd "$APP_DIR" || { bad "进不去应用目录"; exit 1; }
command -v node >/dev/null 2>&1 || { bad "没有 node"; exit 1; }
[ -d node_modules ] || warn "node_modules 不在 —— 依赖没装的话构建会失败（npm ci --omit=optional）"

# 配置文件：systemd 的 EnvironmentFile（若在）或应用目录下的 .env
if [ -z "$CONFIG_FILE" ]; then
  for candidate in /var/lib/lottery/lottery.env "$APP_DIR/.env"; do
    [ -f "$candidate" ] && CONFIG_FILE="$candidate" && break
  done
fi
if [ -f "$CONFIG_FILE" ]; then
  ok "配置文件：$CONFIG_FILE"
  set -a; . "$CONFIG_FILE"; set +a
  # 纯 JS 后端要放行训练，否则训练任务会被直接拒绝（退出码 2）
  if [ "${LOTTERY_ALLOW_SLOW_TRAINING:-}" != "1" ]; then
    warn "配置里没有 LOTTERY_ALLOW_SLOW_TRAINING=1 —— 纯 JS 后端下后台训练会被拒绝"
  fi
else
  warn "没找到配置文件（/var/lib/lottery/lottery.env 或 $APP_DIR/.env）"
fi

if [ -n "$TARBALL" ]; then
  [ -f "$TARBALL" ] || { bad "找不到交付包：$TARBALL"; exit 1; }
  ok "交付包：$TARBALL"
fi

# ---------------------------------------------------------------- 1. 停服务
# 先停：rm -rf .next 会把正在运行的实例脚下的文件抽走，
# 构建期间站点本来就不可用，不如明确停掉，别半死不活地对外服务。
if systemctl is-active --quiet "$SERVICE"; then
  log "停止服务 $SERVICE"
  systemctl stop "$SERVICE" || { bad "停服务失败"; exit 1; }
else
  log "服务 $SERVICE 本来就没在跑"
fi

# ---------------------------------------------------------------- 2. 备份旧构建
if [ -d "$APP_DIR/.next" ]; then
  log "备份现有构建到 .next.prev（回滚用）"
  rm -rf "$APP_DIR/.next.prev"
  mv "$APP_DIR/.next" "$APP_DIR/.next.prev" || { bad "备份 .next 失败"; exit 1; }
fi

# ---------------------------------------------------------------- 3. 解包新代码
if [ -n "$TARBALL" ]; then
  log "解包并覆盖应用目录"
  tar -xzf "$TARBALL" -C "$APP_DIR" || rollback
  [ -d "$APP_DIR/Up" ] || { bad "包里没有 Up/ 目录（包不对？）"; rollback; }
  cp -a "$APP_DIR/Up/." "$APP_DIR/" || { bad "覆盖应用目录失败"; rollback; }
  rm -rf "$APP_DIR/Up"
  ok "代码已更新"
fi

# ---------------------------------------------------------------- 4. 构建
log "构建（next build）……"
if ! as_user npm run build; then
  bad "构建失败"
  rollback
fi
ok "构建完成"

# ---------------------------------------------------------------- 5. 拷 static
# Next 的 standalone 产物默认不含 .next/static（官方文档）——
# 漏这一步 = 每个 JS chunk 都 500 = 整站 ChunkLoadError 白屏。
log "拷贝静态资源到 standalone"
rm -rf "$APP_DIR/.next/standalone/.next/static"
cp -r "$APP_DIR/.next/static" "$APP_DIR/.next/standalone/.next/static" || { bad "拷 static 失败"; rollback; }
ok "static 已拷贝"

# ---------------------------------------------------------------- 6. 自检（启动前）
if [ -f "$APP_DIR/scripts/verify-standalone.sh" ]; then
  log "部署自检（启动前）"
  as_user bash "$APP_DIR/scripts/verify-standalone.sh" || { bad "自检未通过"; rollback; }
else
  warn "没有 scripts/verify-standalone.sh（老版本交付包），跳过自检"
fi

# ---------------------------------------------------------------- 7. 启动
log "启动服务 $SERVICE"
systemctl start "$SERVICE" || { bad "启动服务失败"; rollback; }
sleep 3
if systemctl is-active --quiet "$SERVICE"; then
  ok "服务已启动"
else
  bad "服务启动后不是 active 状态"
  rollback
fi

# ---------------------------------------------------------------- 8. 复检（含线上 HTTP）
if [ -f "$APP_DIR/scripts/verify-standalone.sh" ]; then
  log "部署复检（启动后，含线上请求）"
  as_user bash "$APP_DIR/scripts/verify-standalone.sh" || { bad "复检未通过"; rollback; }
fi

# ---------------------------------------------------------------- 9. 收尾
if [ "${KEEP_BACKUP:-0}" = "1" ]; then
  ok "保留 .next.prev（KEEP_BACKUP=1）"
else
  rm -rf "$APP_DIR/.next.prev"
  ok "已清理 .next.prev"
fi

printf '\n'
ok "部署完成 ✅"
printf '   提交版本：%s\n' "$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo '未知')"
printf '   健康检查：%s\n' "$(curl -s --max-time 10 http://127.0.0.1:6660/api/health 2>/dev/null || echo '未响应')"
printf '\n'
