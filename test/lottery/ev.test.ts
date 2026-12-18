import { describe, expect, it } from 'vitest';
import {
  breakEvenJackpot,
  computeRolloverEv,
  poissonShareFactor,
} from '../../src/lib/lottery/ev';

describe('奖池滚存 EV 与分奖折扣模型', () => {
  it('泊松分奖折扣在 λ→0 时趋近 1，随 λ 增大而严格递减', () => {
    expect(poissonShareFactor(0)).toBe(1);
    expect(poissonShareFactor(1e-9)).toBeCloseTo(1, 8);
    const s1 = poissonShareFactor(0.5);
    const s2 = poissonShareFactor(2.0);
    expect(s1).toBeLessThan(1);
    expect(s2).toBeLessThan(s1);
    expect(s1).toBeCloseTo((1 - Math.exp(-0.5)) / 0.5, 10);
  });

  it('冷门选号比热门选号保留更高的分奖比例与净期望', () => {
    const base = {
      jackpotPool: 50_000_000,
      totalCombinations: 17_721_088, // 双色球 C(33,6)*16
      ticketsSold: 180_000_000,
    };
    const cold = computeRolloverEv({ ...base, popularityMultiplier: 0.4 });
    const hot = computeRolloverEv({ ...base, popularityMultiplier: 3.0 });
    expect(cold.shareFactor).toBeGreaterThan(hot.shareFactor);
    expect(cold.netEv).toBeGreaterThan(hot.netEv);
  });

  it('盈亏平衡点满足 computeRolloverEv(breakEven) 的 netEv ≈ 0', () => {
    const params = {
      totalCombinations: 17_721_088,
      ticketsSold: 150_000_000,
      ticketPrice: 2,
      taxRate: 0.2,
      lowerTierEv: 0.35,
      popularityMultiplier: 1.0,
    };
    const be = breakEvenJackpot(params);
    expect(be).toBeGreaterThan(0);
    const check = computeRolloverEv({ ...params, jackpotPool: be });
    expect(check.netEv).toBeCloseTo(0, 6);
  });
});
