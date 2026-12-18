#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# scripts/copy-to-up.py
#
# 本地打包：仓库根 → Up/（部署包）。服务器只做 npm ci / npm run build / npm run start，
# 不做任何验证（类型检查 / 单元测试都不在服务器跑）。
#
# 因此质量门禁必须发生在**本地打包时**：
#   1) 类型检查      npx tsc --noEmit
#   2) 单元测试      npx vitest run
#   3) 构建校验      npm run build   （可选，--with-build 打开）
# 任一步失败 ⇒ 退出码 1 ⇒ 不产出任何包，Up/ 保持上一次的好包。
#
# 本项目没有 ESLint（package.json 里没有 lint 脚本，也没有 eslint 依赖），
# 所以门禁是「类型检查 + 单元测试」两步，比通用约定少一步 lint。
#
# 打包流程（全部在 Up.staging/ 内完成，最后一步才原子替换 Up/）：
#   门禁通过 → 清空 staging → 拷贝白名单内容 → 拷贝 lock
#   → 包内自检 → 删除旧 Up/ → staging 改名 Up/
#
# 用法：
#   python scripts/copy-to-up.py                # 打包（默认 Up/）
#   python scripts/copy-to-up.py --with-build   # 额外在本地跑一次 next build
#   UP_DEST=/tmp/up python scripts/copy-to-up.py   # 改目标目录
#
# 打成 tar.gz：
#   Linux / macOS：tar -czf lottery-up-$(date +%Y%m%d).tar.gz Up/
#   Windows：      python scripts/make-tar.py lottery-up-20261213.tar.gz
#                  （Windows 自带的 tar.exe 是 bsdtar，处理不了包里的
#                    带括号/方括号目录名（app/(marketing)、app/app/games/[code]…），
#                    会报「Couldn't visit directory」；make-tar.py 用 Python 的
#                    tarfile 打，输出仍是标准 gzip tar）

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys

# Windows 控制台默认 GBK，emoji / 部分符号会抛 UnicodeEncodeError。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, ValueError):
        pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEST = os.environ.get('UP_DEST') or os.path.join(ROOT, 'Up')
STAGING = os.path.join(ROOT, '.Up.staging')

WITH_BUILD = '--with-build' in sys.argv[1:]

# 整目录进包（服务器构建 / 运行必需）
DIRS = [
    'app',        # Next 路由与服务端组件
    'src',        # 库代码 + src/scripts/collect.ts（运行时被 jobs/runner spawn）
    'content',    # 营销文案：src/lib/marketing/content.ts 在运行时读 cwd/content
    'deploy',     # lottery.service / nginx.conf
]

# docs/ 里的运维文档（docs/superpowers 是历史设计稿，不进包）
DOCS = [
    'DEPLOY.md',
    'ui-stages.md',
    'predict-algorithms.md',
    'mcp.md',
]

# scripts/ 白名单：服务器要用的运维脚本。
# 注意 scripts/train-lstm.ts 是 src/lib/train/runner.ts 在运行时 spawn 的，
# 少了它后台训练功能直接不可用。
SCRIPTS = [
    'train-lstm.ts',             # 后台训练入口（runner.spawnTrain 会 spawn 它）
    'bundle-model.ts',           # 模型打包（model:bundle）
    'compare-models.ts',         # 两个模型版本的逐号差异对比（诊断用）
    'export-backup.ts',          # 开奖数据 ZIP 导出（backup:export）
    'seed.ts',                   # 手动补种
    'migrate-schema.ts',         # 手动建表 + 补列 + 补索引
    'migrate-sqlite-to-mysql.ts',# 旧库迁移（一次性）
    'install-systemd.sh',        # systemd 单元安装脚本
    'install-tfjs-node.sh',      # 原生训练后端（tfjs-node）安装脚本（国内网络不通也能装）
    'audit-predictions.ts',      # 预测体检：逐彩种核对「有没有真算」（服务器上可直接跑）
    'backtest-predict.ts',       # 预测滚动回测：对比基线融合与回测奖惩（服务器上可直接跑）
    'verify-standalone.sh',      # 部署后自检：static 有没有拷进 standalone（漏了会整站白屏）
    'deploy.sh',                # 服务器部署一条龙：解包→构建→拷 static→自检→重启→复检（带回滚）
]

# 根目录文件（构建必需）
ROOT_FILES = [
    'package.json',
    'package-lock.json',
    'next.config.ts',
    'tsconfig.json',
    'next-env.d.ts',
    'proxy.ts',        # Next 16 的 middleware（放在仓库根）
    '.env.example',
    'vitest.config.ts',
    # Apache 2.0 第 4(a) 条：分发时必须附带许可证副本 —— 交付包不给就不合规。
    'LICENSE',
    'NOTICE',
]

# 包内绝不能出现的东西（自检用）
FORBIDDEN_NAMES = {'.env', '.env.local', 'node_modules', '.next', '.git', '.Up.staging', 'test'}
FORBIDDEN_SUFFIX = ('.test.ts', '.test.tsx', '.spec.ts', '.spec.tsx', '.log')


def run(cmd: list[str], cwd: str = ROOT, label: str | None = None) -> int:
    """执行子命令并透传输出；Windows 上 npm/npx 是 .cmd，需要 shell。"""
    if label:
        print(f'  > {label}')
    result = subprocess.run(cmd, cwd=cwd, shell=(os.name == 'nt'))
    return result.returncode


def fail(message: str) -> None:
    print(f'\n[FAIL] {message}', file=sys.stderr)
    sys.exit(1)


# ---------------------------------------------------------------------------
# 0. 质量门禁 —— 必须在拷贝任何文件之前
# ---------------------------------------------------------------------------
def _pid_alive(pid: int) -> bool:
    """进程是否还活着（跨平台）。

    Windows 上没有 os.kill(pid, 0)，用 tasklist 判活。
    """
    if os.name == 'nt':
        try:
            out = subprocess.run(
                ['tasklist', '/FI', f'PID eq {pid}', '/NH'],
                capture_output=True,
                text=True,
                check=False,
            ).stdout
        except (OSError, subprocess.SubprocessError):
            return False
        return str(pid) in out
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _process_command_lines() -> list[str]:
    """列出本机所有 node 进程的命令行（跨平台）。

    Windows 没有 ps（POSIX 的），用 PowerShell 的 CIM 查询代替。
    """
    if os.name == 'nt':
        cmd = [
            'powershell', '-NoProfile', '-NonInteractive', '-Command',
            "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" "
            "| ForEach-Object { $_.CommandLine }",
        ]
    else:
        cmd = ['ps', '-eo', 'pid,args']
    try:
        return subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            check=False,
        ).stdout.splitlines()
    except (OSError, subprocess.SubprocessError):
        return []


def dev_server_running() -> bool:
    """本项目是否还跑着 next dev。

    打包门禁要跑 e2e 测试，而 e2e 会为本项目目录起一个 next dev。
    Next 16 不允许同一目录并存两个 dev server —— 本机跑着 dev server 时，
    e2e 必然失败，等于白等 20 分钟。这里提前拦下来。

    两个信号：
      · .next/dev/lock 里的 pid 还活着（Next 16 的 dev 锁由 SWC 原生的
        字节区间锁实现，**不是独占打开**，所以「读它会 PermissionError」
        这个老判据在 Windows 上不成立 —— 必须读内容里的 pid 再判活）
      · 进程列表里有指向本目录的 next dev

    ⚠ 漏掉这个检测的后果（实测踩过）：dev server 与门禁并行 →
    tsc 按 tsconfig 的 include 打开 .next/dev/types/**/*.ts 并持有，
    同时 Next 要重新生成 routes.d.ts → open 被拒 EBUSY →
    Next 无限重试并退出；tsc 也可能读到写了一半的 .d.ts 报 TS1128 → 门禁失败。
    """
    lock_file = os.path.join(ROOT, '.next', 'dev', 'lock')
    if os.path.exists(lock_file):
        try:
            with open(lock_file, 'r', encoding='utf-8') as f:
                content = f.read()
        except OSError:
            # 真的被独占打开 → 正在运行
            return True
        # 锁文件里有 Next 写的 {pid, appUrl, ...}。
        # dev server 异常退出可能留下孤儿锁文件，所以还要确认 pid 还活着。
        try:
            info = json.loads(content)
        except (ValueError, TypeError):
            info = {}
        pid = info.get('pid') if isinstance(info, dict) else None
        if isinstance(pid, int) and _pid_alive(pid):
            return True

    flat_root = ROOT.replace('\\', '/').lower()
    for line in _process_command_lines():
        low = line.replace('\\', '/').lower()
        if 'next' in low and 'dev' in low and flat_root in low:
            return True
    return False


def clean_stale_dev_types() -> None:
    """删掉 dev server 留下的 .next/dev/types。

    为什么必须清：tsconfig 的 include 里有 `.next/dev/types/**/*.ts`，所以
    `tsc --noEmit` 会去读这些文件。dev server 被强杀（或者正在重编译时被杀）
    会留下**写了一半**的 routes.d.ts / validator.ts，类型检查就会报
    “TS1128: Declaration or statement expected”—— 报错位置在 .next 里，
    与业务代码无关，纯属残留。

    dev server 运行时这些文件会被重新生成，而门禁本来就要求 dev server 停着，
    所以这里删掉是安全的。
    """
    dev_types = os.path.join(ROOT, '.next', 'dev', 'types')
    if not os.path.isdir(dev_types):
        return
    try:
        shutil.rmtree(dev_types, ignore_errors=True)
        print('[gate] 已清理残留的 .next/dev/types（dev server 中断留下的半截文件）')
    except OSError as exc:
        print(f'[gate] ! 清理 .next/dev/types 失败（可能仍会导致类型检查报错）：{exc}', file=sys.stderr)


def run_quality_gate() -> None:
    def assert_no_dev_server(when: str) -> None:
        if dev_server_running():
            print(f'[gate] 检测到本项目还跑着 next dev（{when}）—— e2e 测试起不来自己的 dev server，')
            print('       门禁必然失败。先停掉开发服务器再打包（Up/ 保持上一次的好包）。')
            fail('存在运行中的 dev server，未产出任何包。')

    assert_no_dev_server('门禁开始时')
    clean_stale_dev_types()
    # 再查一次：dev server 可能是在门禁跑到一半时才被启动的
    # （实测踩过：打包开始时没有、跑 tsc 之前才起 → tsc 打开
    #  .next/dev/types/*.d.ts 并持有，Next 重新生成 routes.d.ts 时 EBUSY，
    #  两边一起完蛋：Next 无限重试后退出，tsc 可能读到写了一半的 .d.ts 报 TS1128）。
    assert_no_dev_server('类型检查前')

    print('[gate] 1/3 · 类型检查 ...')
    if run(['npx', 'tsc', '--noEmit']) != 0:
        fail('类型检查未通过 —— 未产出任何包（Up/ 保持上一次的好包）。')

    print('[gate] 2/3 · 单元测试 ...')
    if run(['npx', 'vitest', 'run']) != 0:
        fail('单元测试未通过 —— 未产出任何包（Up/ 保持上一次的好包）。')

    if WITH_BUILD:
        print('[gate] 3/3 · 构建校验（next build）...')
        if run(['npm', 'run', 'build']) != 0:
            fail('构建未通过 —— 未产出任何包（Up/ 保持上一次的好包）。')
    else:
        print('[gate] 3/3 · 构建校验跳过（加 --with-build 打开；服务器也会 build）')

    print('[gate] 质量门禁全部通过 —— 开始打包\n')


# ---------------------------------------------------------------------------
# 1. 拷贝内容
# ---------------------------------------------------------------------------
def copy_dirs(target: str) -> None:
    for name in DIRS:
        src_dir = os.path.join(ROOT, name)
        if not os.path.isdir(src_dir):
            fail(f'{name}/ 不存在 —— 打包必须在仓库根目录执行')
        shutil.copytree(
            src_dir,
            os.path.join(target, name),
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns('__pycache__', '*.test.ts', '*.test.tsx', '*.spec.ts'),
        )
    print(f'  ✓ 目录 {len(DIRS)} 个：{", ".join(DIRS)}')


def copy_scripts(target: str) -> None:
    scripts_out = os.path.join(target, 'scripts')
    os.makedirs(scripts_out, exist_ok=True)
    copied = 0
    for name in SCRIPTS:
        src_path = os.path.join(ROOT, 'scripts', name)
        if not os.path.isfile(src_path):
            print(f'  ! scripts/{name} 不存在，跳过', file=sys.stderr)
            continue
        shutil.copy2(src_path, os.path.join(scripts_out, name))
        copied += 1
    print(f'  ✓ scripts/ {copied} 个白名单脚本')


def copy_docs(target: str) -> None:
    docs_out = os.path.join(target, 'docs')
    os.makedirs(docs_out, exist_ok=True)
    copied = 0
    for name in DOCS:
        src_path = os.path.join(ROOT, 'docs', name)
        if not os.path.isfile(src_path):
            continue
        shutil.copy2(src_path, os.path.join(docs_out, name))
        copied += 1
    print(f'  ✓ docs/ {copied} 个运维文档')


def copy_models(target: str) -> None:
    """已提交的模型拓扑（*.json）进包；权重 .bin 不进 git，由「模型导入」ZIP 落盘。

    只拷**git 跟踪的**文件：工作目录里可能有刚训练出来、尚未提交的模型
    （data/models/*-model.json 与 *.bin 都在 .gitignore 里）。把这种
    「只有拓扑没有权重」的半截模型打进交付包，服务器上会拿到一个加载
    就失败、只能退回均匀分布的模型 —— 比没有模型更让人困惑。

    git 不可用时退化为只拷 README / .gitignore（宁可不拷，也不拷半截模型）。
    """
    models_out = os.path.join(target, 'data', 'models')
    os.makedirs(models_out, exist_ok=True)
    src_models = os.path.join(ROOT, 'data', 'models')
    copied = 0

    tracked: set[str] = set()
    try:
        result = subprocess.run(
            ['git', 'ls-files', '--', 'data/models'],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )
        if result.returncode == 0:
            tracked = {
                os.path.basename(line)
                for line in result.stdout.splitlines()
                if line.strip()
            }
    except (OSError, subprocess.SubprocessError):
        tracked = set()

    if os.path.isdir(src_models):
        for name in os.listdir(src_models):
            src_path = os.path.join(src_models, name)
            if not os.path.isfile(src_path):
                continue
            if name in ('README.md', '.gitignore'):
                shutil.copy2(src_path, os.path.join(models_out, name))
                continue
            # 只有 git 跟踪的 *.json 才进包
            if name.endswith('.json') and name in tracked:
                shutil.copy2(src_path, os.path.join(models_out, name))
                copied += 1
    print(f'  ✓ data/models/ {copied} 个模型拓扑（权重 .bin 由导入流程落盘）')


def copy_seed_data(target: str) -> None:
    """把开奖历史数据包（lottery-backup*.zip|json）打进交付包。

    为什么必须打进去：交付包是**自包含**的部署单元 —— 传上去、解包、
    走一遍 /setup，第 ④ 页就自动把 3.8 万期历史导进去。
    早先数据包在包外，要单独 scp 一次；漏传了就出现「初始化成功但没有
    历史数据」（实测踩过：页面只说「没有找到历史数据包」，用户不知道
    是没传还是文件名不对）。

    放哪：包内的 `data/backups/` —— 它是应用自己写备份归档的目录，
    也正是初始化向导第 ④ 页的搜索路径之一（src/lib/backup/seed-data.ts
    的 seedDataDirs() 里有 <应用目录>/data/backups）。

    源目录（按优先级）：seed-data/ → data/seed/ → data/backups/。
    一个都没有就跳过（包仍然有效，只是没有历史数据）。
    """
    source_dirs = [
        os.path.join(ROOT, 'seed-data'),
        os.path.join(ROOT, 'data', 'seed'),
        os.path.join(ROOT, 'data', 'backups'),
    ]
    out_dir = os.path.join(target, 'data', 'backups')
    os.makedirs(out_dir, exist_ok=True)

    copied: list[tuple[str, int]] = []
    for src_dir in source_dirs:
        if not os.path.isdir(src_dir):
            continue
        for name in sorted(os.listdir(src_dir)):
            if not re.match(r'^lottery-backup.*\.(zip|json)$', name, re.IGNORECASE):
                continue
            src_path = os.path.join(src_dir, name)
            if not os.path.isfile(src_path):
                continue
            dst_path = os.path.join(out_dir, name)
            if os.path.exists(dst_path):
                continue
            shutil.copy2(src_path, dst_path)
            copied.append((name, os.path.getsize(dst_path)))

    if not copied:
        print('  ! 没有找到开奖历史数据包（seed-data/ data/seed/ data/backups/）'
              ' —— 包内不含历史数据，第 ④ 页会提示「没有找到历史数据包」')
        return
    total = sum(size for _, size in copied)
    print(f'  ✓ data/backups/ {len(copied)} 个历史数据包'
          f'（{total / 1024 / 1024:.1f} MB）'
          + ''.join(f'\n      · {name}' for name, _ in copied))


def copy_root_files(target: str) -> None:
    copied = 0
    for name in ROOT_FILES:
        src_path = os.path.join(ROOT, name)
        if not os.path.isfile(src_path):
            print(f'  ! {name} 不存在，跳过', file=sys.stderr)
            continue
        shutil.copy2(src_path, os.path.join(target, name))
        copied += 1
    print(f'  ✓ 根配置文件 {copied} 个')


# ---------------------------------------------------------------------------
# 2. 包内自检（任一失败即阻断）
# ---------------------------------------------------------------------------
def verify_bundle(target: str) -> None:
    print('\n[verify] 交付包自检 ...')
    problems: list[str] = []

    required = [
        'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json',
        'proxy.ts', '.env.example', 'app', 'src', 'scripts', 'content', 'deploy',
        'src/scripts/collect.ts', 'scripts/train-lstm.ts', 'data/models',
        # Apache 2.0 第 4(a) 条：分发时必须附带许可证副本
        'LICENSE',
    ]
    for name in required:
        if not os.path.exists(os.path.join(target, name)):
            problems.append(f'缺少 {name}')

    # 禁止出现的东西
    for cur, dirs, files in os.walk(target):
        for name in list(dirs):
            if name in FORBIDDEN_NAMES:
                problems.append(f'不应包含目录 {os.path.relpath(os.path.join(cur, name), target)}')
                dirs.remove(name)
        for name in files:
            if name in FORBIDDEN_NAMES:
                problems.append(f'不应包含文件 {os.path.relpath(os.path.join(cur, name), target)}')
            if name.endswith(FORBIDDEN_SUFFIX):
                problems.append(f'不应包含测试文件 {os.path.relpath(os.path.join(cur, name), target)}')

    # package.json 必须能解析，且 build / start 脚本齐全
    pkg_path = os.path.join(target, 'package.json')
    if os.path.isfile(pkg_path):
        try:
            with open(pkg_path, 'r', encoding='utf-8') as fh:
                pkg = json.load(fh)
        except json.JSONDecodeError as exc:
            problems.append(f'package.json 解析失败：{exc}')
            pkg = None
        if pkg:
            scripts = pkg.get('scripts', {})
            for key in ('build', 'start'):
                if key not in scripts:
                    problems.append(f'package.json 缺少 {key} 脚本')
            # 运行时 spawn 用 npx tsx ⇒ tsx 必须在依赖里（devDependencies 也算）
            deps = {**pkg.get('dependencies', {}), **pkg.get('devDependencies', {})}
            if 'tsx' not in deps:
                problems.append('package.json 缺少 tsx（后台采集/训练会在运行时 spawn 它）')

    # 营销文案不能空：src/lib/marketing/content.ts 运行时读 cwd/content
    content_dir = os.path.join(target, 'content')
    if os.path.isdir(content_dir) and not os.listdir(content_dir):
        problems.append('content/ 是空的')

    if problems:
        for item in problems:
            print(f'  [x] {item}', file=sys.stderr)
        fail('交付包自检未通过 —— 未替换 Up/（上一次的好包仍在）。按上面提示修完再重跑。')

    print('  [ok] 必需文件齐全、无测试文件、无密钥文件、package.json 可用')


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
def main() -> None:
    if not os.path.isfile(os.path.join(ROOT, 'package.json')):
        fail(f'找不到 package.json —— 请在仓库根目录执行（当前推断根: {ROOT}）')

    run_quality_gate()

    print(f'[pack] 构建交付包到 {os.path.relpath(STAGING, ROOT)}/ ...')
    if os.path.exists(STAGING):
        shutil.rmtree(STAGING, ignore_errors=True)
    os.makedirs(STAGING, exist_ok=True)

    copy_dirs(STAGING)
    copy_scripts(STAGING)
    copy_docs(STAGING)
    copy_models(STAGING)
    copy_seed_data(STAGING)
    copy_root_files(STAGING)

    verify_bundle(STAGING)

    # 自检通过才替换：先删旧包，再把 staging 改名
    if os.path.exists(DEST):
        print(f'\n[swap] 替换 {os.path.relpath(DEST, ROOT)}/ ...')
        shutil.rmtree(DEST, ignore_errors=True)
    os.replace(STAGING, DEST)

    file_count = 0
    total_bytes = 0
    for cur, _dirs, files in os.walk(DEST):
        for name in files:
            file_count += 1
            try:
                total_bytes += os.path.getsize(os.path.join(cur, name))
            except OSError:
                pass

    print(f'\n[done] 打包完成：{os.path.relpath(DEST, ROOT)}/ '
          f'({file_count} 文件 · {total_bytes / 1024 / 1024:.1f} MB)')
    print('\n下一步：')
    print(f'  tar -czf lottery-up-$(date +%Y%m%d).tar.gz {os.path.relpath(DEST, ROOT)}/')
    print('  scp lottery-up-*.tar.gz user@server:/opt/')
    print('\n服务器只做三件事：')
    print('  # ⚠ 顺序不能反：npm ci 会清空 node_modules，手动装的 tfjs-node 会被清掉')
    print('  sudo -u lottery npm ci --omit=optional   # 纯 JS 后端：0 漏洞、少 390MB')
    print('  # （想用原生后端才装，且必须放在 npm ci 之后；装完别再跑 npm ci）')
    print('  # sudo -u lottery bash scripts/install-tfjs-node.sh')
    print('  sudo -u lottery npm run build            # 不做类型检查（本地门禁已做）')
    print('  sudo -u lottery cp -r .next/static .next/standalone/.next/')
    print('（类型检查 / 单元测试已在本地打包门禁跑过，服务器不重跑）')
    print('配置文件里加一行 LOTTERY_ALLOW_SLOW_TRAINING=1（纯 JS 后端下允许训练）')


if __name__ == '__main__':
    main()
