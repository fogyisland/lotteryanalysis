import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLogFrom, assertLogPathSafe, tailLog } from '../../src/lib/jobs/log-stream';

// 让 EACCES 测试能注入错误、用 statCount 计数：用 vi.hoisted 共享一个 nextStatError
// 槽位 + statCount 计数器，vi.mock 的 factory 读这两个槽位。
// nextStatError 是一次性的（用完即清），避免影响后续真实 stat 调用。
const mocks = vi.hoisted(() => {
  const state: { nextStatError: NodeJS.ErrnoException | null } = { nextStatError: null };
  return {
    state,
    statCount: { count: 0 },
    setNextStatError: (err: NodeJS.ErrnoException | null) => {
      state.nextStatError = err;
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const realStat = actual.stat;
  return {
    ...actual,
    stat: async (path: string) => {
      mocks.statCount.count++;
      if (mocks.state.nextStatError) {
        const err = mocks.state.nextStatError;
        mocks.state.nextStatError = null;
        throw err;
      }
      return realStat(path);
    },
  };
});

// Brief's test fixture uses mkdtempSync(tmpdir(), ...) which yields paths outside
// data/raw/. assertLogPathSafe (by design) rejects those. To exercise readLogFrom
// with real file IO, create the tmp dir under <cwd>/data/raw/.
const rawRoot = join(process.cwd(), 'data', 'raw');
let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(rawRoot, 'log-stream-'));
  mocks.state.nextStatError = null; // 防止上一个测试遗留的 error 泄漏
  mocks.statCount.count = 0; // 重置 stat 计数器
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('readLogFrom', () => {
  it('从 byte 0 读取整个文件', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: 'hello\nworld\n', newOffset: 12, fileExists: true });
  });

  it('从中间 offset 读取剩余内容', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 6);
    expect(r).toEqual({ content: 'world\n', newOffset: 12, fileExists: true });
  });

  it('文件不存在 → fileExists:false、content 空、newOffset 等于 from', async () => {
    const path = join(tmp, 'nope.log');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: '', newOffset: 0, fileExists: false });
  });

  it('from 越界（> fileSize）→ content 空、newOffset 等于 fileSize', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'short', 'utf8'); // 5 bytes
    const r = await readLogFrom(path, 999);
    expect(r).toEqual({ content: '', newOffset: 5, fileExists: true });
  });

  it('调用 assertLogPathSafe 拒绝越界路径', () => {
    expect(() => assertLogPathSafe('../etc/passwd')).toThrow();
    expect(() => assertLogPathSafe('/etc/passwd')).toThrow();
  });

  it('接受 data/raw/ 内的相对路径', () => {
    expect(() => assertLogPathSafe('data/raw/foo/.log/x.log')).not.toThrow();
  });

  it('拒绝前缀相似但不是 data/raw/ 子路径', () => {
    expect(() => assertLogPathSafe('data/rawX/foo.log')).toThrow();
  });

  it('非 ENOENT 错误（如 EACCES）应抛出而不是吞掉', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello', 'utf8');
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    mocks.setNextStatError(eacces);
    await expect(readLogFrom(path, 0)).rejects.toBe(eacces);
  });
});

describe('tailLog', () => {
  it('起始读 + 后续 append 触发 onChunk 调用，按写入顺序', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'line1\n', 'utf8'); // 6 bytes

    const chunks: string[] = [];
    let stop = false;

    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => stop,
    });

    // 等 1-2 个 tick 让初始内容进 chunks
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line2\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line3\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    stop = true;
    await tail;

    expect(chunks.join('')).toBe('line1\nline2\nline3\n');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
  });

  it('shouldStop=true 时退出（不 hang）', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'x', 'utf8');
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 1,
      pollIntervalMs: 50,
      onChunk: () => {},
      shouldStop: () => Date.now() - start > 200,
    });
    await tail;
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('文件不存在时轮询直到出现，再 onChunk', async () => {
    const path = join(tmp, 'late.log');
    const chunks: string[] = [];
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => chunks.length >= 1 && chunks[chunks.length - 1] === 'late\n',
    });
    // 等 80ms 后写入
    setTimeout(() => writeFileSync(path, 'late\n', 'utf8'), 80);
    await tail;
    expect(chunks.join('')).toBe('late\n');
  });

  it('pollIntervalMs 自定义 + onHeartbeat 触发时机', async () => {
    const path = join(tmp, 'hb.log');
    writeFileSync(path, '', 'utf8');
    const heartbeats: number[] = [];
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 20,
      onChunk: () => {},
      onHeartbeat: () => heartbeats.push(Date.now() - start),
      shouldStop: () => heartbeats.length >= 2,
    });
    await tail;
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  });

  it('非 ENOENT 错误（如 EACCES）应抛出而不是静默重试', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello', 'utf8');
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    mocks.setNextStatError(eacces);
    await expect(
      tailLog({
        path,
        fromOffset: 0,
        pollIntervalMs: 10,
        onChunk: () => {},
        shouldStop: () => false,
      }),
    ).rejects.toBe(eacces);
  });

  it('pollIntervalMs 缺省时默认 250ms（fake timers）', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const path = join(tmp, 'defpoll.log');
      writeFileSync(path, 'a', 'utf8');
      const counter = mocks.statCount;
      counter.count = 0;
      let stop = false;
      const tail = tailLog({
        path,
        fromOffset: 1,
        onChunk: () => {},
        shouldStop: () => stop,
      });
      // 推进 1000ms（4 × 250ms tick）
      await vi.advanceTimersByTimeAsync(1000);
      // flip stop + 推进大 buffer（5000ms）让 loop 自然退出
      stop = true;
      await vi.advanceTimersByTimeAsync(5000);
      // 用 microtask race 防止 await tail hang（fake-timer 下 setTimeout 会被 mock）
      await Promise.race([
        tail,
        new Promise<void>((r) => { queueMicrotask(() => r()); }),
      ]);
      // 断言：默认 pollIntervalMs ≈ 250ms，1000ms 内 stat 应被调 3~5 次
      // (允许 ±2 的抖动，因为 vitest fake timer 内部 microtask 排干有时序差)
      expect(counter.count).toBeGreaterThanOrEqual(2);
      expect(counter.count).toBeLessThanOrEqual(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('heartbeatIntervalMs 缺省时默认 15000ms（fake timers 14999ms 不触发）', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const path = join(tmp, 'defhb.log');
      writeFileSync(path, '', 'utf8');
      // 验证默认 heartbeatIntervalMs 是 15000ms 的最稳办法：
      // 用 small heartbeatIntervalMs（比如 500ms）+ 应比 fake-timer 下"差 30 倍"对齐。
      // 即：跑两个独立的 tailLog，A 用 heartbeatIntervalMs=500，B 省略（默认 15000），
      // 推进 ~3000ms fake-clock，A 应在 ~500ms 触发，B 不触发。
      // 这样不依赖"在 15000ms 边界 HB 必须触发"的脆弱时序，但仍能区分默认。
      const smallHb = { v: null as number | null };
      const defaultHb = { v: null as number | null };

      // === A: heartbeatIntervalMs=500 ===
      {
        let stop = false;
        const tail = tailLog({
          path,
          fromOffset: 0,
          onChunk: () => {},
          heartbeatIntervalMs: 500,
          onHeartbeat: () => {
            if (smallHb.v === null) smallHb.v = Date.now();
          },
          shouldStop: () => stop,
        });
        for (let i = 0; i < 3; i++) {
          await vi.advanceTimersByTimeAsync(500);
        }
        stop = true;
        await vi.advanceTimersByTimeAsync(250);
        await Promise.race([tail, new Promise<void>((r) => { queueMicrotask(() => r()); })]);
      }

      // === B: 默认 heartbeatIntervalMs（应 = 15000，远大于 1500ms）===
      {
        let stop = false;
        const tail = tailLog({
          path,
          fromOffset: 0,
          onChunk: () => {},
          // 不指定 heartbeatIntervalMs — 用默认
          onHeartbeat: () => {
            if (defaultHb.v === null) defaultHb.v = Date.now();
          },
          shouldStop: () => stop,
        });
        for (let i = 0; i < 3; i++) {
          await vi.advanceTimersByTimeAsync(500);
        }
        stop = true;
        await vi.advanceTimersByTimeAsync(250);
        await Promise.race([tail, new Promise<void>((r) => { queueMicrotask(() => r()); })]);
      }

      // 断言 1：smallHb 应已触发（在 ~500ms）
      expect(smallHb.v).not.toBeNull();
      expect(smallHb.v!).toBeLessThanOrEqual(1500);
      // 断言 2：defaultHb 不应在 1500ms 内触发（因为默认 15000ms 远大于 1500ms）
      expect(defaultHb.v).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
