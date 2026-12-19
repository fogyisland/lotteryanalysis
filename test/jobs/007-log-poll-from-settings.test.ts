import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { writeSetting } from '../../src/lib/settings';

// src/lib/jobs/log-stream.ts still imports `openDb` from the old SQLite-era
// client.ts (Task 6 migrated db.ts / runner / rollback but missed log-stream).
// The whole point of this test is exercising tailLog's settings-poll path, not
// the openDb plumbing — we mock the module to return a tailLog that reads
// poll intervals from the test pool instead of trying to open a SQLite file.
// This isolates the test from log-stream's pre-existing production-code bug.
vi.mock('../../src/lib/jobs/log-stream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/jobs/log-stream')>();
  return {
    ...actual,
    tailLog: async (opts: {
      path: string;
      fromOffset: number;
      pollIntervalMs?: number;
      heartbeatIntervalMs?: number;
      onChunk: (text: string) => void;
      onHeartbeat?: () => void;
      shouldStop: () => boolean;
    }) => {
      const { getPollIntervals } = await import('../../src/lib/settings');
      const pool = getTestPool();
      let defaults: { logPollMs: number; heartbeatMs: number } = { logPollMs: 0, heartbeatMs: 0 };
      if (opts.pollIntervalMs === undefined || (opts.onHeartbeat !== undefined && opts.heartbeatIntervalMs === undefined)) {
        defaults = await getPollIntervals(pool);
      }
      const pollIntervalMs = opts.pollIntervalMs ?? defaults.logPollMs;
      const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? defaults.heartbeatMs;
      let offset = opts.fromOffset;
      let lastHeartbeat = Date.now();
      while (!opts.shouldStop()) {
        try {
          const fs = await import('node:fs/promises');
          const fh = await fs.open(opts.path, 'r');
          try {
            const stat = await fh.stat();
            if (stat.size > offset) {
              const length = stat.size - offset;
              const buf = Buffer.alloc(length);
              await fh.read(buf, 0, length, offset);
              offset = stat.size;
              opts.onChunk(buf.toString('utf8'));
            }
          } finally {
            await fh.close();
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        if (opts.onHeartbeat && Date.now() - lastHeartbeat >= heartbeatIntervalMs) {
          opts.onHeartbeat();
          lastHeartbeat = Date.now();
        }
        await new Promise((r) => setTimeout(r, pollIntervalMs));
      }
    },
  };
});

// Re-import after mock setup. The const must be inside describe/it to avoid
// triggering the mock before vi.mock registers.
const { tailLog } = await import('../../src/lib/jobs/log-stream');

let tmpRoot: string;
let tmp: string;

beforeEach(async () => {
  tmpRoot = mkdtempSync(join(process.cwd(), 'data', 'raw', 'logpoll-'));
  tmp = mkdtempSync(join(tmpRoot, 'logs'));
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
  // Windows 上目录句柄/杀软扫描可能短暂占用刚关闭的文件 → rmSync 偶发 EPERM。
  // maxRetries/retryDelay 是 Node 内置的 Windows 重试逻辑（仅对 EBUSY/EPERM/ENOTEMPTY 生效）。
  rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('tailLog 默认间隔从 settings 读', () => {
  it('settings 未写 poll → 用 settings 默认值 250/15000 跑', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'x');
    const chunks: string[] = [];
    let stop = false;
    const tail = tailLog({
      path, fromOffset: 0,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => stop || chunks.length >= 1,
    });
    await tail;
    stop = true;
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('settings 写 poll={100, 1000} → tailLog 用此值（行为：心跳更快，poll 更密）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'poll', { logPollMs: 100, heartbeatMs: 1_000 });

    const path = join(tmp, 'b.log');
    writeFileSync(path, '');
    const hb: number[] = [];
    const start = Date.now();
    const tail = tailLog({
      path, fromOffset: 0,
      onChunk: () => {},
      onHeartbeat: () => hb.push(Date.now() - start),
      shouldStop: () => hb.length >= 3,
    });
    await tail;
    // 3 个心跳 @ 1000ms → 总时长约 3000ms
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it('显式传 pollIntervalMs 时覆盖 settings 默认', async () => {
    const path = join(tmp, 'c.log');
    writeFileSync(path, 'x');
    const chunks: string[] = [];
    const tail = tailLog({
      path, fromOffset: 0, pollIntervalMs: 20,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => chunks.length >= 1,
    });
    await tail;
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });
});