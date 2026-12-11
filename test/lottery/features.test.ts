// src/lib/lottery/features.ts —— 形态特征 + 反大众热选度。
import { describe, it, expect } from 'vitest';
import {
  extractFeatures,
  checkShape,
  midpointOf,
  zoneBounds,
  POPULAR_THRESHOLD,
} from '../../src/lib/lottery/features';

const SSQ = { mainMin: 1, mainMax: 33 };

describe('形态特征', () => {
  it('和值 / 跨度 / 奇偶 / 大小', () => {
    const f = extractFeatures([1, 2, 3, 4, 5, 6], SSQ);
    expect(f.sum).toBe(21);
    expect(f.span).toBe(5);
    expect(f.oddCount).toBe(3);
    expect(f.evenCount).toBe(3);
    expect(f.bigCount).toBe(0);      // 中点 17，1–6 全是小号
    expect(f.smallCount).toBe(6);
  });

  it('AC 值：连号越少离散度越高', () => {
    const scattered = extractFeatures([1, 5, 12, 20, 27, 33], SSQ);
    const consecutive = extractFeatures([1, 2, 3, 4, 5, 6], SSQ);
    expect(scattered.acValue).toBeGreaterThan(consecutive.acValue);
    // 连号 6 个：差值只有 {1,2,3,4,5} 5 种 → AC = 5 - 5 = 0
    expect(consecutive.acValue).toBe(0);
  });

  it('质合：1 既非质数也非合数，按合数计', () => {
    const f = extractFeatures([1, 2, 3, 4, 5, 6], SSQ);
    expect(f.primeCount).toBe(3);        // 2 3 5
    expect(f.compositeCount).toBe(3);   // 1 4 6
  });

  it('三区分布（1–33 → 1-11 / 12-22 / 23-33）', () => {
    const f = extractFeatures([1, 5, 12, 20, 25, 33], SSQ);
    expect(f.zoneCounts).toEqual([2, 2, 2]);
  });

  it('连号组数与最长连号', () => {
    const f = extractFeatures([1, 2, 3, 8, 9, 20], SSQ);
    expect(f.consecutiveGroups).toBe(2);
    expect(f.longestConsecutive).toBe(3);
  });

  it('同尾号组数', () => {
    const f = extractFeatures([1, 11, 22, 23, 30, 33], SSQ);
    // 尾数：1(1,11) / 3(23,33) / 2(22) / 0(30) → 两组同尾
    expect(f.tailGroups).toBe(2);
  });

  it('等差与对称图形', () => {
    expect(extractFeatures([3, 6, 9, 12, 15, 18], SSQ).isArithmetic).toBe(true);
    expect(extractFeatures([1, 5, 12, 20, 27, 33], SSQ).isArithmetic).toBe(false);
    // 首尾和 1+33=34 = 5+27=32? 不等 → 不对称
    expect(extractFeatures([1, 5, 12, 20, 27, 33], SSQ).isSymmetric).toBe(false);
    // 1+20=21 = 5+16=21 → 对称
    expect(extractFeatures([1, 5, 8, 13, 16, 20], SSQ).isSymmetric).toBe(true);
  });

  it('大小分界与三区分界与既有分析层一致', () => {
    expect(midpointOf(1, 33)).toBe(17);
    expect(midpointOf(0, 9)).toBe(4);
    expect(zoneBounds(1, 33)).toEqual([1, 11, 12, 22, 23, 33]);
    expect(zoneBounds(0, 9)).toEqual([0, 3, 4, 7, 8, 9]);
  });

  it('数字型彩种（0 起算）也能算', () => {
    const f = extractFeatures([0, 3, 5, 8, 9, 1], { mainMin: 0, mainMax: 9 });
    expect(f.sum).toBe(26);
    expect(f.bigCount).toBe(3); // 分界 4：5 8 9 算大号
    expect(f.smallCount).toBe(3);
  });
});

describe('反大众热选度', () => {
  it('「01-02-03-04-05-06」这种大众组合热度远高于分散组合', () => {
    const popular = extractFeatures([1, 2, 3, 4, 5, 6], SSQ);
    const scattered = extractFeatures([8, 14, 21, 26, 30, 33], SSQ);
    expect(popular.popularity).toBeGreaterThan(scattered.popularity);
    expect(popular.popularity).toBeGreaterThan(POPULAR_THRESHOLD);
    expect(popular.popularityReasons.length).toBeGreaterThan(0);
  });

  it('给出可解释的原因（不是黑箱分数）', () => {
    const f = extractFeatures([1, 2, 3, 4, 5, 6], SSQ);
    const joined = f.popularityReasons.join('；');
    expect(joined).toContain('生日号');
    expect(joined).toContain('连号');
  });

  it('分数在 0–100 之间且可复现', () => {
    const a = extractFeatures([7, 13, 19, 25, 28, 31], SSQ);
    const b = extractFeatures([7, 13, 19, 25, 28, 31], SSQ);
    expect(a.popularity).toBe(b.popularity);
    expect(a.popularity).toBeGreaterThanOrEqual(0);
    expect(a.popularity).toBeLessThanOrEqual(100);
  });
});

describe('形态过滤', () => {
  const combo = [1, 2, 3, 4, 5, 6];

  it('和值不在区间 → 不通过并说明原因', () => {
    const f = extractFeatures(combo, SSQ);
    const verdict = checkShape(f, { sumRange: [70, 130] });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join()).toContain('和值');
  });

  it('全部满足 → 通过', () => {
    const f = extractFeatures(combo, SSQ);
    expect(checkShape(f, { sumRange: [10, 40], spanRange: [1, 30], oddRatio: [2, 4] }).pass).toBe(true);
  });

  it('AC 值下限与热选度上限都能拦', () => {
    const f = extractFeatures(combo, SSQ);
    expect(checkShape(f, { acMin: 3 }).pass).toBe(false);
    expect(checkShape(f, { acMin: 0 }).pass).toBe(true);
    expect(checkShape(f, { popularityMax: 10 }).pass).toBe(false);
  });
});
