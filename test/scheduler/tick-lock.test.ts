// test/scheduler/tick-lock.test.ts
//
// 调度器单飞锁：同一时刻只允许一轮 tick。
//
// 为什么重要：instrumentation 里是 `setInterval(runTickSafely, 60_000)`。
// 没有锁时，一轮卡住的 tick（数据库慢查询、备份打包、MySQL 重启）会让
// 下一轮立刻叠上来 —— 采集/备份被重复触发，连接池（10 条）被抽干，
// 最后整站查询一起排队到超时。
import { afterEach, describe, expect, it } from 'vitest';
import {
  TICK_LOCK_STALE_MS,
  isTickRunning,
  releaseTickLock,
  tryAcquireTickLock,
} from '../../src/lib/scheduler/tick';

afterEach(() => {
  releaseTickLock();
});

describe('tick 单飞锁', () => {
  it('拿到锁后第二轮拿不到', () => {
    expect(tryAcquireTickLock(1_000)).toBe(true);
    expect(isTickRunning()).toBe(true);
    expect(tryAcquireTickLock(1_001)).toBe(false);
  });

  it('释放之后可以再拿', () => {
    expect(tryAcquireTickLock(1_000)).toBe(true);
    releaseTickLock();
    expect(isTickRunning()).toBe(false);
    expect(tryAcquireTickLock(1_100)).toBe(true);
  });

  it('超过兜底时长判定为卡死，强制接管', () => {
    expect(tryAcquireTickLock(1_000)).toBe(true);
    // 差一点点：仍在运行，跳过
    expect(tryAcquireTickLock(1_000 + TICK_LOCK_STALE_MS - 1)).toBe(false);
    // 超时：接管（否则调度器会永久停摆）
    expect(tryAcquireTickLock(1_000 + TICK_LOCK_STALE_MS + 1)).toBe(true);
    expect(isTickRunning()).toBe(true);
  });
});
