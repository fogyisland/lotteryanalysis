#!/usr/bin/env python3
"""把 Up/ 打成 tar.gz（Windows 自带的 bsdtar 对带括号/方括号的目录名会报错，
所以用 Python 的 tarfile —— 输出仍是标准 gzip tar，服务器 tar -xzf 直接能解）。"""

import os
import sys
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "Up")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, "lottery-up-" + __import__("datetime").datetime.now().strftime("%Y%m%d") + ".tar.gz"
)


def add_filter(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
    # 只保留文件与目录；符号链接、Windows  junctions 一律跳过（交付包里没有）
    if info.isfile() or info.isdir():
        return info
    return None


count = 0
with tarfile.open(OUT, "w:gz", compresslevel=9) as tar:
    for dirpath, dirnames, filenames in os.walk(SRC):
        dirnames.sort()
        filenames.sort()
        rel = os.path.relpath(dirpath, ROOT)
        tar.add(dirpath, arcname=rel, recursive=False, filter=add_filter)
        count += 1
        for name in filenames:
            full = os.path.join(dirpath, name)
            tar.add(full, arcname=os.path.relpath(full, ROOT), filter=add_filter)
            count += 1

size = os.path.getsize(OUT)
print(f"[OK] {OUT}  {size / 1024 / 1024:.2f} MB  {count} entries")
