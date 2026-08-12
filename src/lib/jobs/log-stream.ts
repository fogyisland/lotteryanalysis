import { open, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const RAW_ROOT = resolve(process.cwd(), 'data/raw') + sep;

export const DEFAULT_POLL_INTERVAL_MS = 250;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

export function assertLogPathSafe(path: string): void {
  const abs = resolve(process.cwd(), path);
  if (!(abs + sep).startsWith(RAW_ROOT) && abs !== RAW_ROOT.slice(0, -1)) {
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
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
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
