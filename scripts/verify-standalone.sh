#!/usr/bin/env bash
# 部署后自检：确认 standalone 产物完整（尤其是 .next/static）。
#
# 为什么需要这个脚本：
#   systemd 跑的是 `node .next/standalone/server.js`，而 Next 的 standalone
#   产物**默认不包含 .next/static**（官方文档：「does not copy the public or
#   .next/static folders by default」）—— 必须手动 `cp -r .next/static
#   .next/standalone/.next/`。
#   漏了这一步：HTML 能正常返回，但页面引用的每个 JS chunk 都取不到
#   （500 / 404 + MIME type text/plain）→ 浏览器报
#   「ChunkLoadError: Failed to load chunk …」→ **整站白屏**，而且
#   报错信息完全看不出是「少拷了 static」。
#
# 用法：
#   sudo -u lottery bash scripts/verify-standalone.sh
#   APP_DIR=/www/lottery bash scripts/verify-standalone.sh
#
# 退出码：0 = 全部通过；1 = 有问题（会明确指出差在哪）。

set -uo pipefail

APP_DIR="${APP_DIR:-/www/lottery}"
STATIC_SRC="$APP_DIR/.next/static"
STATIC_DST="$APP_DIR/.next/standalone/.next/static"
SERVER_JS="$APP_DIR/.next/standalone/server.js"
BASE_URL="${BASE_URL:-http://127.0.0.1:6660}"

ok()   { printf '\033[1;32m[OK]\033[0m   %s\n' "$*"; }
bad()  { printf '\033[1;31m[FAIL]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[WARN]\033[0m %s\n' "$*"; }
FAILED=0

printf '\n=== standalone 部署自检（%s）===\n\n' "$APP_DIR"

# 1) standalone 入口在不在
if [ -f "$SERVER_JS" ]; then
  ok "standalone 入口存在：$SERVER_JS"
else
  bad "找不到 $SERVER_JS —— build 没跑完，或服务在跑一个已被 rm -rf .next 删掉的旧构建"
  FAILED=1
fi

# 2) static 有没有拷进 standalone
if [ ! -d "$STATIC_SRC" ]; then
  bad "找不到 $STATIC_SRC —— 没有 build 产物"
  FAILED=1
elif [ ! -d "$STATIC_DST" ]; then
  bad "找不到 $STATIC_DST"
  bad "  → 少拷了静态资源：所有 JS/CSS 都会 500，页面直接 ChunkLoadError 白屏"
  bad "  → 修复：sudo -u lottery cp -r $STATIC_SRC $APP_DIR/.next/standalone/.next/static"
  FAILED=1
else
  SRC_COUNT=$(find "$STATIC_SRC" -type f | wc -l | tr -d ' ')
  DST_COUNT=$(find "$STATIC_DST" -type f | wc -l | tr -d ' ')
  if [ "$SRC_COUNT" = "$DST_COUNT" ] && [ "$SRC_COUNT" -gt 0 ]; then
    ok "static 已拷贝完整（$DST_COUNT 个文件）"
  else
    bad "static 不完整：源 $SRC_COUNT 个文件 → standalone $DST_COUNT 个"
    bad "  → 修复：sudo -u lottery rm -rf $STATIC_DST && sudo -u lottery cp -r $STATIC_SRC $APP_DIR/.next/standalone/.next/static"
    FAILED=1
  fi
fi

# 3) 逐个核对：源里的每个文件在 standalone 里都能找到
if [ -d "$STATIC_SRC" ] && [ -d "$STATIC_DST" ]; then
  MISSING=$(cd "$STATIC_SRC" && find . -type f | while read -r f; do
    [ -f "$STATIC_DST/$f" ] || echo "$f"
  done | head -n 10)
  if [ -z "$MISSING" ]; then
    ok "源 static 里的文件在 standalone 中都能找到"
  else
    bad "standalone 里缺少这些文件（最多列 10 个）："
    echo "$MISSING" | sed 's/^/       /'
    FAILED=1
  fi
fi

# 4) BUILD_ID 是否一致（不一致 = 拷的是上一次 build 的 static）
SRC_BUILD_ID="$APP_DIR/.next/BUILD_ID"
DST_BUILD_ID="$APP_DIR/.next/standalone/.next/BUILD_ID"
if [ -f "$SRC_BUILD_ID" ] && [ -f "$DST_BUILD_ID" ]; then
  if [ "$(cat "$SRC_BUILD_ID")" = "$(cat "$DST_BUILD_ID")" ]; then
    ok "BUILD_ID 一致（$(cat "$SRC_BUILD_ID")）"
  else
    bad "BUILD_ID 不一致：源 $(cat "$SRC_BUILD_ID") vs standalone $(cat "$DST_BUILD_ID")"
    bad "  → static 是上一次 build 的，重新 cp 一次"
    FAILED=1
  fi
fi

# 5) 服务在跑的话，直接请求一个 chunk + 健康检查
CHUNK=$(find "$STATIC_DST/chunks" -maxdepth 1 -type f -name '*.js' 2>/dev/null | head -n 1)
if [ -n "$CHUNK" ]; then
  CHUNK_NAME=$(basename "$CHUNK")
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE_URL/_next/static/chunks/$CHUNK_NAME" 2>/dev/null)
  if [ "$CODE" = "200" ]; then
    ok "线上 chunk 可访问（200）：$CHUNK_NAME"
  elif [ -z "$CODE" ]; then
    warn "服务似乎没在 $BASE_URL 上跑（跳过 HTTP 检查）"
  else
    bad "线上 chunk 返回 $CODE：$BASE_URL/_next/static/chunks/$CHUNK_NAME"
    bad "  → 页面会报 ChunkLoadError：多半是 static 没拷进 standalone，或服务没重启"
    FAILED=1
  fi
fi

HEALTH=$(curl -s --max-time 10 "$BASE_URL/api/health" 2>/dev/null)
if [ -n "$HEALTH" ]; then
  ok "健康检查：$HEALTH"
fi

printf '\n'
if [ "$FAILED" -eq 0 ]; then
  printf '\033[1;32m自检通过 —— 部署完整。\033[0m\n\n'
  exit 0
fi
printf '\033[1;31m自检未通过 —— 按上面的提示修复后再重启服务。\033[0m\n\n'
exit 1
