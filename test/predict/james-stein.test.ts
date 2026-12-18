import { describe, expect, it } from 'vitest';
import { jamesSteinLambda, jamesSteinProbabilities } from '../../src/lib/predict/james-stein';

describe('James-Stein 多项分布收缩', () => {
  it('空样本或极小样本时完全收缩到均匀分布 (λ = 1)', () => {
    expect(jamesSteinLambda([0, 0, 0, 0], 0, 4)).toBe(1);
    expect(jamesSteinLambda([1, 0, 0, 0], 1, 4)).toBe(1);
    const out = jamesSteinProbabilities([0, 0, 0, 0], 0, 4, 2);
    expect(out).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('完全均匀的计数 → λ = 1，返回精确基准概率', () => {
    const counts = new Array(10).fill(50);
    expect(jamesSteinLambda(counts, 500, 10)).toBe(1);
    const probs = jamesSteinProbabilities(counts, 500, 10, 3);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(3, 10);
    probs.forEach((p) => expect(p).toBeCloseTo(0.3, 10));
  });

  it('强系统性偏差时 λ 显著下降，保留真实信号', () => {
    const counts = [200, 10, 10, 10, 10, 10, 10, 10, 10, 10];
    const total = counts.reduce((a, b) => a + b, 0);
    const lambda = jamesSteinLambda(counts, total, 10);
    expect(lambda).toBeLessThan(0.1);
    const probs = jamesSteinProbabilities(counts, total, 10, 1);
    expect(probs[0]!).toBeGreaterThan(0.6);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });

  it('支持带偏移的原地输出缓冲区', () => {
    const buf = new Array(6).fill(0);
    jamesSteinProbabilities([10, 50, 0, 0, 0, 0], 60, 3, 1, buf, 0, 3);
    expect(buf.slice(0, 3)).toEqual([0, 0, 0]);
    expect(buf.slice(3, 6).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(buf[4]!).toBeGreaterThan(buf[3]!);
  });
});
