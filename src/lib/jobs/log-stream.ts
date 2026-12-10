import { open, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pool } from '../db/client';
import { getPollIntervals, type PollConfig } from '../settings';
import { allowedRawRoots } from '../paths';

export function assertLogPathSafe(path: string): void {
  // turbopackIgnore：data/raw 是运行时数据目录，不在构建产物里。
  // 不加这个注释，Turbopack 会因为这里的动态路径把整个项目 trace 进产物。
  const abs = resolve(/*turbopackIgnore: true*/ process.cwd(), path);
  // 允许的根：环境变量指向的采集根 + 历史遗留的 <cwd>/data/raw
  // （老库 jobs.log_path 存的是相对路径，要继续能读）。
  const ok = allowedRawRoots().some((root) =>
    (abs + sep).startsWith(root + sep) || abs === root,
  );
  if (!ok) {
    throw new Error(`log path escapes data/raw/: ${path}`);
  }
}

export async function readLogFrom(
  path: string,
  from: number,
): Promise<{ content: string; newOffset: number; fileExists: boolean }> {
  assertLogPathSafe(path);
  let info;
  try {
    info = await stat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { content: '', newOffset: from, fileExists: false };
    }
    throw err;
  }
  const size = info.size;
  if (from >= size) {
    return { content: '', newOffset: size, fileExists: true };
  }
  const fh = await open(path, 'r');
  try {
    const length = size - from;
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, from);
    return { content: buf.toString('utf8'), newOffset: size, fileExists: true };
  } finally {
    await fh.close();
  }
}

export interface TailOptions {
  path: string;
  fromOffset: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  onChunk: (text: string) => void;
  onHeartbeat?: () => void;
  shouldStop: () => boolean;
}

export async function tailLog(opts: TailOptions): Promise<void> {
  assertLogPathSafe(opts.path);
  // 只在真的需要默认值时才开 DB —— openDb 是同步的（mkdir + schema + pragma），
  // 对已显式指定间隔的调用方来说是纯开销，还会顺手在 cwd 下建出 data/ 目录。
  // 心跳间隔只有在传了 onHeartbeat 时才有意义。
  const needsDefaults =
    opts.pollIntervalMs === undefined ||
    (opts.onHeartbeat !== undefined && opts.heartbeatIntervalMs === undefined);
  let intervals: PollConfig = { logPollMs: 0, heartbeatMs: 0 };
  if (needsDefaults) {
    // pool 是 module-level 单例，无需手动开/关。getPollIntervals 是 async。
    intervals = await getPollIntervals(pool);
  }
  const pollIntervalMs = opts.pollIntervalMs ?? intervals.logPollMs;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? intervals.heartbeatMs;
  let offset = opts.fromOffset;
  let lastHeartbeat = Date.now();

  while (!opts.shouldStop()) {
    try {
      const info = await stat(opts.path);
      if (info.size > offset) {
        const fh = await open(opts.path, 'r');
        try {
          const length = info.size - offset;
          const buf = Buffer.alloc(length);
          await fh.read(buf, 0, length, offset);
          offset = info.size;
          opts.onChunk(buf.toString('utf8'));
        } finally {
          await fh.close();
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        // 非 ENOENT（EACCES、磁盘错误等）— 让上层 route handler 接住并 surface
        throw err;
      }
      // ENOENT: 文件还没出现，继续轮询
    }
    if (opts.onHeartbeat && Date.now() - lastHeartbeat >= heartbeatIntervalMs) {
      opts.onHeartbeat();
      lastHeartbeat = Date.now();
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
}
