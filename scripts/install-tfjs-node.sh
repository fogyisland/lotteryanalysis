#!/usr/bin/env bash
# 在服务器上安装 @tensorflow/tfjs-node 原生训练后端。
#
# 为什么不能直接 `npm i @tensorflow/tfjs-node --no-save`：
#
# 那个包的 install 脚本（scripts/install.js）会从 storage.googleapis.com
# 下载**两样东西**：
#   1) libtensorflow 动态库（约 107 MB）
#      tensorflow/libtensorflow/libtensorflow-cpu-linux-x86_64-2.9.1.tar.gz
#   2) N-API 预编译 addon（约 32 KB）
#      tf-builds/pre-built-binary/napi-v8/<版本>/CPU-linux-<版本>.tar.gz
#
# 国内服务器常常连不上 storage.googleapis.com，而这两个下载**失败是静默的**
# —— npm 只留下一个「装上了但加载不了」的包，训练脚本加载原生后端时报错，
# 页面与任务行只说「没有原生后端」，非常难查。
#
# 这个脚本把流程拆开、每一步都可控：
#   · 装包时用 --ignore-scripts，自己负责下载与摆放（不让 npm 悄悄失败）；
#   · 下载源可以走镜像（TFJS_NODE_MIRROR）或代理（TFJS_NODE_PROXY）；
#   · 也可以在能上网的机器上先下载好，拷到服务器用本地文件装
#     （TFJS_NODE_LIB_TARBALL / TFJS_NODE_ADDON_TARBALL）；
#   · 最后跑一次真探针（加载原生后端 + 跑一个算子），打印能不能用。
#
# 用法：
#   # 最常见：服务器能直连 google
#   sudo -u lottery bash scripts/install-tfjs-node.sh
#
#   # 服务器有代理
#   TFJS_NODE_PROXY=http://127.0.0.1:7890 sudo -u lottery bash scripts/install-tfjs-node.sh
#
#   # 用自建镜像（目录结构与 storage.googleapis.com 一致）
#   TFJS_NODE_MIRROR=https://mirror.example.com/ sudo -u lottery bash scripts/install-tfjs-node.sh
#
#   # 在别的机器下载好，拷过来本地安装
#   TFJS_NODE_LIB_TARBALL=/tmp/libtensorflow.tar.gz \
#   TFJS_NODE_ADDON_TARBALL=/tmp/addon.tar.gz \
#   sudo -u lottery bash scripts/install-tfjs-node.sh
#
# 装完必须**重新构建并重启应用**：先 `npm run build`（让 Next/Turbopack
# 把 tfjs-node 解析进产物），再在宝塔面板重启该项目。
# ⚠ 如果先 build 后装包：Turbopack 在 build 时就把可选 import 编成了
#   `Cannot find module '@tensorflow/tfjs-node'` 的占位模块 —— 页面会显示
#   「包已安装但加载失败」，必须重新 build 才生效。

set -euo pipefail

APP_DIR="${APP_DIR:-/www/lottery}"
TFJS_NODE_VERSION="${TFJS_NODE_VERSION:-4.22.0}"
# 预编译 addon 只发布到 napi-v8（binary.napi_versions = 3..8）；
# 运行时 Node 的 napi 版本更高也没关系（N-API 向后兼容）。
NAPI_VERSION="${NAPI_VERSION:-8}"
LIBTENSORFLOW_VERSION="${LIBTENSORFLOW_VERSION:-2.9.1}"
MIRROR="${TFJS_NODE_MIRROR:-https://storage.googleapis.com/}"
PROXY="${TFJS_NODE_PROXY:-}"
LIB_TARBALL="${TFJS_NODE_LIB_TARBALL:-}"
ADDON_TARBALL="${TFJS_NODE_ADDON_TARBALL:-}"

PKG_DIR="$APP_DIR/node_modules/@tensorflow/tfjs-node"
DEPS_LIB_DIR="$PKG_DIR/deps/lib"
ADDON_DIR="$PKG_DIR/lib/napi-v${NAPI_VERSION}"

log()  { printf '\033[1;34m[tfjs-node]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[tfjs-node]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[tfjs-node]\033[0m %s\n' "$*" >&2; exit 1; }

need_cmd() { command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"; }

download() {
  # download <url> <目标文件>
  local url="$1" out="$2"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$PROXY" ]; then
      curl -fL --retry 2 --connect-timeout 20 -x "$PROXY" -o "$out" "$url"
    else
      curl -fL --retry 2 --connect-timeout 20 -o "$out" "$url"
    fi
  else
    need_cmd wget
    if [ -n "$PROXY" ]; then
      wget -q --tries=2 --timeout=20 -e "https_proxy=$PROXY" -O "$out" "$url"
    else
      wget -q --tries=2 --timeout=20 -O "$out" "$url"
    fi
  fi
}

# ---------------------------------------------------------------- 0. 前置检查
[ -d "$APP_DIR" ] || die "应用目录不存在：$APP_DIR（可用 APP_DIR=... 指定）"
cd "$APP_DIR"
need_cmd node
need_cmd npm
need_cmd tar

ARCH="$(uname -m)"
if [ "$ARCH" != "x86_64" ] && [ "${TFJS_NODE_SKIP_ARCH_CHECK:-0}" != "1" ]; then
  die "官方只发布 x86_64 的预编译原生后端，当前机器是 $ARCH —— 只能用纯 JS 后端。"
fi

log "应用目录：$APP_DIR"
log "node：$(node -v) · npm：$(npm -v) · 架构：$ARCH"

# ---------------------------------------------------------------- 1. 装包
# --ignore-scripts：不跑包自带的 install 脚本（它会自己下载，且失败是静默的）。
# --no-save：不写 package.json / package-lock.json。
# ⚠ 必须在 `npm ci` **之后**执行：npm ci 会删掉整个 node_modules。
log "安装 @tensorflow/tfjs-node@$TFJS_NODE_VERSION（不跑包自带脚本）…"
npm i --no-save --ignore-scripts "@tensorflow/tfjs-node@$TFJS_NODE_VERSION"

[ -d "$PKG_DIR" ] || die "安装后仍找不到 $PKG_DIR"

# ---------------------------------------------------------------- 2. libtensorflow
LIB_SO="$DEPS_LIB_DIR/libtensorflow.so.2"
if [ -e "$LIB_SO" ] || [ -e "$DEPS_LIB_DIR/libtensorflow.so.2.9.1" ]; then
  log "libtensorflow 动态库已就位，跳过下载。"
else
  TMP_LIB="$(mktemp -t libtensorflow-XXXXXX.tar.gz)"
  if [ -n "$LIB_TARBALL" ]; then
    log "使用本地 libtensorflow 包：$LIB_TARBALL"
    cp "$LIB_TARBALL" "$TMP_LIB"
  else
    URL="${MIRROR}tensorflow/libtensorflow/libtensorflow-cpu-linux-x86_64-${LIBTENSORFLOW_VERSION}.tar.gz"
    log "下载 libtensorflow（约 107 MB）：$URL"
    download "$URL" "$TMP_LIB" || die "下载失败。服务器连不上 google 时：加 TFJS_NODE_PROXY=<代理>，或用 TFJS_NODE_MIRROR=<镜像>，或在别的机器下载好再用 TFJS_NODE_LIB_TARBALL=<文件> 传上来。"
  fi
  log "解包并摆放到 deps/lib/…"
  TMP_DIR="$(mktemp -d)"
  tar -xzf "$TMP_LIB" -C "$TMP_DIR"
  mkdir -p "$DEPS_LIB_DIR"
  # -L：把压缩包里的符号链接解成真实文件（避免 Windows/跨机拷贝后链接失效）
  cp -L "$TMP_DIR"/lib/libtensorflow*.so* "$DEPS_LIB_DIR/"
  rm -rf "$TMP_DIR" "$TMP_LIB"
fi

# ---------------------------------------------------------------- 3. N-API addon
ADDON_FILE="$ADDON_DIR/tfjs_binding.node"
if [ -e "$ADDON_FILE" ]; then
  log "N-API addon 已就位，跳过下载。"
else
  TMP_ADDON="$(mktemp -t tfjs-addon-XXXXXX.tar.gz)"
  if [ -n "$ADDON_TARBALL" ]; then
    log "使用本地 addon 包：$ADDON_TARBALL"
    cp "$ADDON_TARBALL" "$TMP_ADDON"
  else
    URL="${MIRROR}tf-builds/pre-built-binary/napi-v${NAPI_VERSION}/${TFJS_NODE_VERSION}/CPU-linux-${TFJS_NODE_VERSION}.tar.gz"
    log "下载 N-API addon：$URL"
    download "$URL" "$TMP_ADDON" || die "下载失败。服务器连不上 google 时：加 TFJS_NODE_PROXY=<代理>，或用 TFJS_NODE_MIRROR=<镜像>，或在别的机器下载好再用 TFJS_NODE_ADDON_TARBALL=<文件> 传上来。"
  fi
  log "解包并摆放到 lib/napi-v${NAPI_VERSION}/…"
  TMP_DIR="$(mktemp -d)"
  tar -xzf "$TMP_ADDON" -C "$TMP_DIR"
  mkdir -p "$ADDON_DIR"
  cp -L "$TMP_DIR"/napi-v${NAPI_VERSION}/tfjs_binding.node "$ADDON_FILE"
  rm -rf "$TMP_DIR" "$TMP_ADDON"
fi

# ---------------------------------------------------------------- 4. 探针验证
log "探针验证（加载原生后端 + 跑一个算子）…"
# ⚠ 探针里必须先补 Node util 的 isNullOrUndefined ——
#   tfjs-node 4.20–4.23 的发布产物有个打包 bug：它把 tfjs-core 的 util
#   当成 Node 内置 util，调用 isNullOrUndefined（Reshape / eye 等算子会走）
#   会直接 TypeError。应用侧（src/lib/predict/tf.ts 的 patchNodeUtil）已经补过，
#   探针不补就会误报「不可用」。
PROBE_OUT="$(node -e "
  const util = require('util');
  if (typeof util.isNullOrUndefined !== 'function') {
    util.isNullOrUndefined = (v) => v === null || v === undefined;
  }
  (async () => {
    try {
      await import('@tensorflow/tfjs-node');
      const tf = await import('@tensorflow/tfjs');
      const backend = tf.getBackend();
      const t = tf.eye(2);
      t.dispose();
      console.log('OK backend=' + backend);
    } catch (e) {
      console.log('FAIL ' + (e && e.message ? e.message : String(e)));
      process.exit(1);
    }
  })();
" 2>&1)" && PROBE_RC=0 || PROBE_RC=$?

echo "$PROBE_OUT"

if [ "$PROBE_RC" -ne 0 ]; then
  warn "原生后端仍然不可用。按报错对号入座："
  warn "  · libtensorflow.so.2: cannot open shared object file → 动态库没摆对（看上面的 deps/lib 目录）"
  warn "  · libstdc++.so.6: cannot open shared object file   → 缺运行时库：apt-get install -y libstdc++6"
  warn "  · GLIBC_2.xx not found                             → 系统太老，只能用纯 JS"
  warn "  · JavaScript heap out of memory                    → 内存不足（原生后端要 1–2 GB）"
  warn "  · NODE_MODULE_VERSION 不匹配                       → 换 Node 20/22"
  exit 1
fi

log "原生后端可用 ✓"
log "下一步：重新构建并重启应用（顺序不能少）："
log "        sudo -u lottery npm run build"
log "        然后在宝塔面板重启该项目 —— 训练日志第一行应显示「TensorFlow 后端：tfjs-node（原生）」。"
log "⚠ 先 build 后装包的话必须再 build 一次：否则构建产物里没有 tfjs-node，"
log "  页面会显示「原生后端包已安装，但当前加载失败（Cannot find module）」。"
log "注意：原生后端只在「手动 npm i --no-save」的前提下存在；"
log "      任何一次 npm ci 之后都要重跑本脚本（并重新 build）。"
