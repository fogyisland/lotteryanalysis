import { describe, expect, it } from 'vitest';
import {
  calibrateShrinkage,
  lambdaFromSlope,
  MAX_LAMBDA,
} from '../../src/lib/predict/shrinkage';

/** 确定性伪随机（mulberry32），保证测试可复现。 */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBagDraws(count: number, pool: number, pick: number, seed: number): number[][] {
  const next = rng(seed);
  return Array.from({ length: count }, () => {
    const set = new Set<number>();
    while (set.size < pick) set.add(Math.floor(next() * pool) + 1);
    return [...set].sort((a, b) => a - b);
  });
}

describe('lambdaFromSlope', () => {
  it('斜率 ≥ 1 → 不收缩；≤ 0 → 取上限；非有限 → 取上限', () => {
    expect(lambdaFromSlope(1)).toBe(0);
    expect(lambdaFromSlope(2)).toBe(0);
    expect(lambdaFromSlope(0.5)).toBeCloseTo(0.5, 10);
    expect(lambdaFromSlope(0)).toBeCloseTo(MAX_LAMBDA, 10);
    expect(lambdaFromSlope(-3)).toBeCloseTo(MAX_LAMBDA, 10);
    expect(lambdaFromSlope(Number.NaN)).toBe(MAX_LAMBDA);
  });
});

describe('calibrateShrinkage', () => {
  it('历史太短 → 取最大收缩', () => {
    const out = calibrateShrinkage(randomBagDraws(10, 33, 6, 1), {
      gameCode: 'ssq', maxNum: 33, positions: 1, drawPickCount: 6,
    });
    expect(out.lambda).toBe(MAX_LAMBDA);
    expect(out.periods).toBe(0);
  });

  it('公平随机开奖：模型只有噪声 → 强收缩（λ 很大）', () => {
    const draws = randomBagDraws(1500, 33, 6, 42);
    const out = calibrateShrinkage(draws, {
      gameCode: 'ssq', maxNum: 33, positions: 1, drawPickCount: 6,
    });
    expect(out.periods).toBeGreaterThan(100);
    expect(out.lambda).toBeGreaterThan(0.7);
  });

  it('号码确实有稳定偏好时 → 收缩明显更弱', () => {
    // 号码 1..6 以更高概率出现：频次模型有真实信号。
    const next = rng(7);
    const draws: number[][] = Array.from({ length: 1500 }, () => {
      const set = new Set<number>();
      while (set.size < 6) {
        const biased = next() < 0.5;
        set.add(biased ? Math.floor(next() * 6) + 1 : Math.floor(next() * 33) + 1);
      }
      return [...set].sort((a, b) => a - b);
    });
    const out = calibrateShrinkage(draws, {
      gameCode: 'ssq', maxNum: 33, positions: 1, drawPickCount: 6,
    });
    const fair = calibrateShrinkage(randomBagDraws(1500, 33, 6, 42), {
      gameCode: 'ssq', maxNum: 33, positions: 1, drawPickCount: 6,
    });
    expect(out.lambda).toBeLessThan(fair.lambda);
    expect(out.lambda).toBeLessThan(0.5);
  });

  it('蓝球（单号、pickCount=1）也可校准', () => {
    const next = rng(3);
    const draws = Array.from({ length: 1000 }, () => [Math.floor(next() * 16) + 1]);
    const out = calibrateShrinkage(draws, {
      gameCode: 'ssq', maxNum: 16, positions: 1, drawPickCount: 1,
    });
    expect(out.lambda).toBeGreaterThan(0.5);
    expect(out.lambda).toBeLessThanOrEqual(MAX_LAMBDA);
  });
});
