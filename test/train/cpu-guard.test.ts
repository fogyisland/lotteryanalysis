// test/train/cpu-guard.test.ts
//
// CPU 配额守卫：占空比超上限就补睡，把整体占用压回上限内。
import { describe, it, expect } from 'vitest';
import {
  CpuGuard,
  DEFAULT_MAX_CPU_RATIO,
  maxCpuRatioFromEnv,
} from '../../src/lib/train/cpu-guard';

/**
 * 造一个可控的守卫：时钟、CPU 计数、补睡都由测试驱动。
 *
 * clock:  墙钟（ms），advance() 推进
 * cpuUs:  进程累计 CPU 时间（µs）
 * slept:  记录每次补睡的时长
 *
 * cores 默认给 1：这样「上限 0.9」就是「最多用 0.9 核」，与单线程语义一致。
 * 多核换算另有一组用例。
 */
function makeGuard(maxRatio: number, maxSleepMs = 5000, cores = 1) {
  let wall = 0;
  let cpuUs = 0;
  const slept: number[] = [];
  const guard = new CpuGuard({
    maxRatio,
    maxSleepMs,
    cores,
    now: () => wall,
    cpuUsage: () => ({ user: cpuUs, system: 0 }),
    sleep: (ms) => {
      slept.push(ms);
      wall += ms; // 真睡：墙钟走，CPU 不涨
    },
  });
  return {
    guard,
    slept,
    /** 推进时间并消耗 CPU（burn = 消耗的 CPU 毫秒，elapsed = 经过的墙钟毫秒）。 */
    burn(burn: number, elapsed: number) {
      wall += elapsed;
      cpuUs += burn * 1000;
    },
  };
}

describe('CPU 配额守卫', () => {
  it('默认上限是 90%（给系统留 10%）', () => {
    expect(DEFAULT_MAX_CPU_RATIO).toBe(0.9);
    expect(maxCpuRatioFromEnv(undefined)).toBe(0.9);
    expect(maxCpuRatioFromEnv('')).toBe(0.9);
  });

  it('环境变量可调上限，非法值回退默认', () => {
    expect(maxCpuRatioFromEnv('0.5')).toBe(0.5);
    expect(maxCpuRatioFromEnv('1')).toBe(1);
    expect(maxCpuRatioFromEnv('abc')).toBe(0.9);
    expect(maxCpuRatioFromEnv('0')).toBe(0.9);
    expect(maxCpuRatioFromEnv('1.5')).toBe(0.9);
    expect(maxCpuRatioFromEnv('-1')).toBe(0.9);
  });

  it('占用率在上限内 → 不补睡', () => {
    const { guard, slept, burn } = makeGuard(0.9);
    burn(500, 600); // 83% 占用
    expect(guard.pace()).toBe(0);
    expect(slept).toEqual([]);
  });

  it('占满 CPU → 补睡到刚好落在上限', () => {
    const { guard, slept, burn } = makeGuard(0.9);
    burn(1000, 1000); // 100% 占用
    const sleptMs = guard.pace();
    // 需要 1000/0.9 - 1000 = 111.1ms 的墙钟增量才能把占比压到 90%
    expect(sleptMs).toBe(112);
    expect(slept).toEqual([112]);
    // 补睡后占用率回到上限
    expect(guard.ratio()).toBeLessThanOrEqual(0.9 + 1e-9);
  });

  it('连续满负荷 → 每一轮都让出对应的时间（稳态 90%）', () => {
    const { guard, slept, burn } = makeGuard(0.9);
    burn(1000, 1000);
    guard.pace();
    const firstSlept = slept[0]!;

    burn(1000, 1000); // 又一轮满负荷
    guard.pace();
    expect(slept.length).toBe(2);
    // 第二轮的补睡量与第一轮同量级（稳态）
    expect(slept[1]).toBeGreaterThan(firstSlept * 0.8);
    expect(slept[1]).toBeLessThan(firstSlept * 1.3);
    expect(guard.ratio()).toBeLessThanOrEqual(0.9 + 1e-9);
  });

  it('单次补睡有上限，不会一口气睡死', () => {
    const { guard, slept, burn } = makeGuard(0.5, 1000);
    burn(10_000, 10_000); // 100% 占用，但上限压到 50%
    expect(guard.pace()).toBe(1000);
    expect(slept).toEqual([1000]);
  });

  it('上限设为 1 → 完全不限速', () => {
    const { guard, slept, burn } = makeGuard(1);
    burn(5000, 5000);
    expect(guard.pace()).toBe(0);
    expect(slept).toEqual([]);
  });

  it('多核机器：上限按核数换算（16 核 → 允许 14.4 核）', () => {
    const { guard, slept, burn } = makeGuard(0.9, 5000, 16);
    expect(guard.coreCount).toBe(16);
    expect(guard.limit).toBeCloseTo(14.4, 6);
    // 单线程纯 JS 后端（占 1 核）远低于上限 → 不补睡
    burn(1000, 1000);
    expect(guard.pace()).toBe(0);
    expect(slept).toEqual([]);
  });

  it('多核机器：超过核数上限才补睡（原生后端线程池用满 16 核）', () => {
    const { guard, slept, burn } = makeGuard(0.9, 5000, 4);
    expect(guard.limit).toBeCloseTo(3.6, 6);
    // 4 线程满负荷 → 占 4 核 > 3.6 核上限 → 需要补睡
    burn(4000, 1000);
    const sleptMs = guard.pace();
    expect(sleptMs).toBeGreaterThan(0);
    expect(slept).toEqual([sleptMs]);
    expect(guard.ratio()).toBeLessThanOrEqual(3.6 + 1e-9);
  });

  it('墙钟没走 → 不动作（避免除零）', () => {
    const { guard, slept } = makeGuard(0.9);
    expect(guard.pace()).toBe(0);
    expect(slept).toEqual([]);
  });
});
