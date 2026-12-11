// src/lib/lottery/randomness.ts —— 卡方检验（随机性体检）。
import { describe, it, expect } from 'vitest';
import {
  chiSquareAgainstUniform,
  chiSquareSurvival,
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

  it('判定用的是「实际幅度」而不是只看 p 值（大样本下小偏离也算一致）', () => {
    // 33 个号各偏离约 3 个标准差（正负抵消，总数不变）：
    // χ² 很大 → p 极小，但每个号的偏离都在正常抽样波动范围内 → 不该报警
    const counts = new Array<number>(33).fill(0);
    for (let i = 0; i < 33; i++) {
      counts[i] = 600 + (i % 2 === 0 ? 73 : -73);
    }
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.pValue).toBeLessThan(0.001);
    expect(result.maxSigma).toBeLessThan(5);
    expect(result.verdict).toBe('consistent');
    expect(result.note).toContain('无显著差异');
  });

  it('说明文字里带上归一化统计量与最大偏离', () => {
    const counts = new Array<number>(33).fill(600);
    const result = chiSquareAgainstUniform(counts, 3300, 6);
    expect(result.note).toContain('χ²/df');
    expect(result.note).toContain('标准差');
  });
});
