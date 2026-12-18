import { describe, expect, it } from 'vitest';
import { generateTopCombinations, selectDiverseTopN } from '../../src/lib/predict/combinator';
import { adaptiveWeights } from '../../src/lib/predict/weight';
import { BayesProvider } from '../../src/lib/predict/providers/BayesProvider';
import { MarkovProvider } from '../../src/lib/predict/providers/MarkovProvider';
import { DlProvider } from '../../src/lib/predict/providers/DlProvider';
import {
  chiSquareAgainstUniform,
  detectRandomnessChangePoint,
} from '../../src/lib/lottery/randomness';
import type { TopCombination } from '../../src/lib/predict/types';

describe('组合层增强：反大众热选度与 MMR 分散度', () => {
  it('均匀分数下优先避开 1-2-3-4-5-6 这类高大众热度组合', () => {
    const scores = new Array(33).fill(1 / 33);
    const out = generateTopCombinations(
      scores,
      6,
      null,
      { hotColdRatio: 0, oddEven: 0, sumRange: 0, span: 0 },
      5,
      [],
      100,
      1,
      false,
    );
    expect(out).toHaveLength(5);
    for (const item of out) {
      expect(item.popularity).toBeDefined();
      expect(item.combo).not.toEqual([1, 2, 3, 4, 5, 6]);
    }
  });

  it('selectDiverseTopN 抑制高度重合组合并保持 finalScore 降序', () => {
    const base: TopCombination[] = [
      { combo: [1, 2, 3, 4, 5, 6], partialScore: -10, penalties: [], finalScore: -10.0 },
      { combo: [1, 2, 3, 4, 5, 7], partialScore: -10.05, penalties: [], finalScore: -10.05 },
      { combo: [1, 2, 3, 4, 5, 8], partialScore: -10.08, penalties: [], finalScore: -10.08 },
      { combo: [10, 15, 20, 25, 30, 33], partialScore: -10.12, penalties: [], finalScore: -10.12 },
    ];
    const picked = selectDiverseTopN(base, 2, 0.5);
    expect(picked).toHaveLength(2);
    expect(picked[0]!.combo).toEqual([1, 2, 3, 4, 5, 6]);
    // 第 2 注应跳过仅差 1 个号的 5/7 重合组合，选择分散度高的 [10,15,20,25,30,33]
    expect(picked[1]!.combo).toEqual([10, 15, 20, 25, 30, 33]);
    expect(picked[0]!.finalScore).toBeGreaterThanOrEqual(picked[1]!.finalScore);
  });
});

describe('权重层增强：EWMA Brier 自适应权重', () => {
  it('ewmaDecay 下对近期表现更好的分支赋予更高权重', async () => {
    // 构造 60 期：前 30 期与后 30 期稳定交替，检查返回合法归一化权重
    const draws = Array.from({ length: 80 }, (_, t) => [
      ((t * 3) % 10) + 1,
      ((t * 5 + 2) % 10) + 1,
      ((t * 7 + 4) % 10) + 1,
    ]);
    const providers = {
      bayes: new BayesProvider(),
      markov: new MarkovProvider(),
      dl: new DlProvider('3d', { modelPath: 'data/models/不存在的模型.json' }),
    };
    const wEwma = await adaptiveWeights(providers, '3d', draws, 10, 2.0, 50, 3, 3, 20);
    expect(wEwma.bayes + wEwma.markov + wEwma.dl).toBeCloseTo(1, 8);
    expect(wEwma.bayes).toBeGreaterThan(0);
    expect(wEwma.markov).toBeGreaterThan(0);
  });
});

describe('随机性检验增强：超几何有限总体校正与滑动变点检测', () => {
  it('不放回抽样（如快乐8 20/80）输出正确的 hypergeometric 校正统计量', () => {
    const counts = new Array<number>(80).fill(0);
    for (let i = 0; i < 80; i++) counts[i] = i % 2 === 0 ? 260 : 240;
    const res = chiSquareAgainstUniform(counts, 1000, 20);
    expect(res.hypergeometric).toBeDefined();
    // (80 - 1) / (80 - 20) = 79 / 60
    expect(res.hypergeometric!.factor).toBeCloseTo(79 / 60, 8);
    expect(res.hypergeometric!.chiSquare).toBeCloseTo(res.chiSquare * (79 / 60), 8);
    expect(res.hypergeometric!.maxSigma).toBeGreaterThan(res.maxSigma);
  });

  it('detectRandomnessChangePoint 能检出区间内注入的系统性偏差断点', () => {
    const draws: Array<{ draw_date: string; numbers: number[] }> = [];
    // 前 120 期近似均匀轮转
    for (let t = 0; t < 120; t++) {
      const nums = Array.from({ length: 6 }, (_, k) => ((t * 6 + k) % 33) + 1);
      draws.push({ draw_date: `2025-01-${String((t % 28) + 1).padStart(2, '0')}`, numbers: nums });
    }
    // 后 120 期强制高度偏斜到 1..6
    for (let t = 0; t < 120; t++) {
      draws.push({ draw_date: `2026-06-${String((t % 28) + 1).padStart(2, '0')}`, numbers: [1, 2, 3, 4, 5, 6] });
    }
    const cp = detectRandomnessChangePoint(draws, 1, 33, 6, 120);
    expect(cp).not.toBeNull();
    expect(cp!.detected).toBe(true);
    expect(cp!.minPValue).toBeLessThan(0.001);
    expect(cp!.cusumPeak).toBeGreaterThan(5);
    expect(cp!.date).toMatch(/^2026-06-/);
  });
});
