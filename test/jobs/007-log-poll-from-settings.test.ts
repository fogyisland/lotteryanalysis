import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { writeSetting } from '../../src/lib/settings';
import { tailLog } from '../../src/lib/jobs/log-stream';
import type { Db } from '../../src/lib/db/client';

// 把 openDb 包成可注入版本：测试时 monkey-patch tailLog 实际读的 path
const origCwd = process.cwd;
const origDbEnv = process.env.LOTTERY_DB;
let tmpRoot: string;
let tmp: string;
let db: Db;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(process.cwd(), 'data', 'raw', 'logpoll-'));
  tmp = mkdtempSync(join(tmpRoot, 'logs'));
  db = openDb(join(tmpRoot, 'settings.db'));
});

afterEach(() => {
  // 先还原全局状态：rmSync 在 Windows 上可能因残留句柄抛错，
  // 若放在后面会把 process.cwd 的覆写泄漏给下一个用例。
  process.cwd = origCwd;
  if (origDbEnv === undefined) delete process.env.LOTTERY_DB;
  else process.env.LOTTERY_DB = origDbEnv;
  vi.restoreAllMocks();
  db.close();
  rmSync(tmpRoot, { recursive: true, force: true });
});

// 让 tailLog 的 settings 读取落进我们的临时 DB。
// 注意：只 monkey-patch process.cwd 是不够的 —— better-sqlite3 把相对路径原样
// 交给 native 层，由 OS 按真实工作目录解析，JS 层的 process.cwd 覆写对它无效。
// 所以这里同时用 LOTTERY_DB（tailLog 优先读它）指到 tmpRoot/data/lottery.db，
// process.cwd 的覆写只保证 openDb 的 mkdirSync 落在临时目录里。
function swapCwdToTmp() {
  process.cwd = () => tmpRoot;
  process.env.LOTTERY_DB = join(tmpRoot, 'data', 'lottery.db');
}

describe('tailLog 默认间隔从 settings 读', () => {
  it('settings 未写 poll → 用 settings 默认值 250/15000 跑', async () => {
    swapCwdToTmp();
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
    swapCwdToTmp();
    // 写一份新 settings.db 到 cwd/data/lottery.db
    const settingsDb = openDb(join(tmpRoot, 'data', 'lottery.db'));
    writeSetting(settingsDb, 'poll', { logPollMs: 100, heartbeatMs: 1_000 });
    settingsDb.close();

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
    swapCwdToTmp();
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
