// src/lib/lottery/randomness.ts —— 卡方检验（随机性体检）。
import { describe, it, expect } from 'vitest';
import {
  chiSquareAgainstUniform,
  chiSquareSurvival,
  holmBonferroniAdjust,
  runsTest,
  sumDistributionTest,
} from '../../src/lib/lottery/randomness';

describe('卡方分布右尾概率', () => {
  it('χ² = df 时 p ≈ 0.5', () => {
    const p = chiSquareSurvival(10, 10);
    expect(p).toBeGreaterThan(0.4);
    expect(p).toBeLessThan(0.6);
  });

  it('χ² 远大于 df → p 接近 0；远小于 → p 接近 1', () => {
    expect(chiSquareSurvival(100, 10)).toBeLessThan(0.001);
    expect(chiSquareSurvival(1, 10)).toBeGreaterThan(0.9);
  });

  it('小自由度用级数展开（df=1）', () => {
    const p = chiSquareSurvival(3.84, 1);
    expect(p).toBeGreaterThan(0.04);
    expect(p).toBeLessThan(0.06);
  });
});

describe('均匀性检验', () => {
  it('完全均匀的频次 → 与均匀分布一致', () => {
    // 100 期，每期 6 个（33 个号），每个号恰好出现 100*6/33 次（构造近似）
    const counts = new Array<number>(33).fill(0);
    const per = 600;
    for (let i = 0; i < 33; i++) counts[i] = per;
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.chiSquare).toBeCloseTo(0, 6);
    expect(result.verdict).toBe('consistent');
    expect(result.dof).toBe(32);
  });

  it('明显偏斜的频次 → 判定为偏离', () => {
    const counts = new Array<number>(33).fill(0);
    counts[0] = 500;      // 某个号出现得异常多
    counts[1] = 1;
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.verdict).toBe('deviates');
    expect(result.pValue).toBeLessThan(0.001);
    expect(result.normalized).toBeGreaterThan(1.05);
  });

  it('样本不足 → 不下结论', () => {
    const result = chiSquareAgainstUniform(new Array<number>(33).fill(0), 0, 6);
    expect(result.verdict).toBe('consistent');
    expect(result.note).toContain('样本不足');
  });

  it('判定只看 p 值：系统性偏移一定会被检出（哪怕每个号只偏 3 个标准差）', () => {
    // 33 个号各偏离约 3 个标准差（正负抵消，总数不变）：
    // 每个号都偏一点点 = 系统性偏移，不是抽样噪声 → 必须报出来
    const counts = new Array<number>(33).fill(0);
    for (let i = 0; i < 33; i++) {
      counts[i] = 600 + (i % 2 === 0 ? 73 : -73);
    }
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.pValue).toBeLessThan(0.001);
    expect(result.maxSigma).toBeLessThan(5);
    expect(result.verdict).toBe('deviates');
    expect(result.severity).toBe('mild');
    expect(result.note).toContain('统计显著差异');
  });

  it('偏离幅度分级：≥5σ 显著、≥3σ 明显、更小为轻微（仅对已判定为偏离的结果分级）', () => {
    // 造一个「整体显著偏离」的频次：把若干个号同时平移 ±k 个标准差
    const build = (sigma: number, cells: number): number[] => {
      const counts = new Array<number>(33).fill(600);
      const delta = Math.round(sigma * Math.sqrt(600));
      for (let i = 0; i < cells; i += 1) {
        counts[i] = 600 + delta;
        counts[33 - 1 - i] = 600 - delta;
      }
      return counts;
    };
    // 6σ × 3 对号码 → χ² 极大 → p ≈ 0，幅度 ≥5σ
    expect(chiSquareAgainstUniform(build(6, 3), 3300, 6).severity).toBe('severe');
    // 3.5σ × 8 对号码 → 同样显著，幅度落在 3–5σ
    expect(chiSquareAgainstUniform(build(3.5, 8), 3300, 6).severity).toBe('clear');
    // 只是两个号偏 3.5σ：整体检验并不显著（p 很大）→ 判为一致
    expect(chiSquareAgainstUniform(build(3.5, 1), 3300, 6).severity).toBe('none');
    expect(chiSquareAgainstUniform(build(3.5, 1), 3300, 6).verdict).toBe('consistent');
  });

  it('样本够大也不会把微小噪声判成偏离（p 值不随样本量变大而变小）', () => {
    // 10000 期、33 个号，每个号只比期望多 1 次 —— 绝对偏差一样，
    // 但相对期望微不足道 → χ² 很小 → p 很大
    const counts = new Array<number>(33).fill(0);
    for (let i = 0; i < 33; i++) counts[i] = 1818 + (i % 2 === 0 ? 1 : -1);
    const result = chiSquareAgainstUniform(counts, 10000, 6);
    expect(result.pValue).toBeGreaterThan(0.001);
    expect(result.verdict).toBe('consistent');
    expect(result.severity).toBe('none');
  });

  it('说明文字里带上归一化统计量与最大偏离', () => {
    const counts = new Array<number>(33).fill(600);
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.note).toContain('χ²/df');
    expect(result.note).toContain('标准差');
  });
});

describe('多维随机性审计（游程 / 和值 / 多重校正）', () => {
  it('runsTest：严格交替序列游程过多，判定偏离', () => {
    const alt = Array.from({ length: 100 }, (_, i) => i % 2 === 0);
    const res = runsTest(alt);
    expect(res.verdict).toBe('deviates');
    expect(res.pValue).toBeLessThan(0.001);
  });

  it('sumDistributionTest：均匀抽样和值均值接近期望', () => {
    // 构造和值均值为 102（ssq 理论均值 6 * 17 = 102）的样本
    const draws = Array.from({ length: 100 }, () => [1, 2, 16, 18, 32, 33]);
    const res = sumDistributionTest(draws, 1, 33, 6, false);
    expect(res.expectedMean).toBe(102);
    expect(res.observedMean).toBe(102);
    expect(res.verdict).toBe('consistent');
  });

  it('holmBonferroniAdjust：按单调不降步降校正且保持在 [0, 1]', () => {
    const adj = holmBonferroniAdjust([0.005, 0.04, 0.02, 0.5]);
    expect(adj[0]).toBeCloseTo(0.02, 10);
    expect(adj[2]).toBeCloseTo(0.06, 10);
    expect(adj[1]).toBeCloseTo(0.08, 10);
    expect(adj[3]).toBeCloseTo(0.5, 10);
  });
});
