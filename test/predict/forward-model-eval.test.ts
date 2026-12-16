import { describe, expect, it } from 'vitest';
import {
  isForwardModelBetter,
  selectForwardCohort,
  countForwardDraws,
  type ForwardModelEvaluation,
} from '../../src/lib/predict/forward-model-eval';

function evaluation(overrides: Partial<ForwardModelEvaluation> = {}): ForwardModelEvaluation {
  return {
    version: 'kl8-test',
    trainedThrough: '2026-01-01',
    modelMetrics: { samples: 120, brier: 0.19, averageHits: 2.6, hitCounts: {} },
    frequencyMetrics: { samples: 120, brier: 0.2, averageHits: 2.5, hitCounts: {} },
    uniformMetrics: { samples: 120, brier: 0.2, averageHits: 2.5, hitCounts: {} },
    pairedBrierVsFrequency: { mean: -0.01, se: 0.003, z: -3.34, n: 120 },
    pairedBrierVsUniform: { mean: -0.01, se: 0.003, z: -3.34, n: 120 },
    eligibleDraws: 120,
    ...overrides,
  };
}

describe('快乐8 LSTM 前瞻参考结论', () => {
  it('评估固定训练快照之后的前 100 期有效开奖', () => {
    const draws = Array.from({ length: 150 }, (_, index) => ({
      issue: String(index),
      drawDate: `2026-${index < 50 ? '01' : '02'}-${String((index % 28) + 1).padStart(2, '0')}`,
      numbers: index % 2 === 0 ? [1, 2] : [1, 1],
    }));
    const cohort = selectForwardCohort(draws, 'prev@2026-01-31', 2, 100);
    expect(cohort).toHaveLength(50);
    expect(cohort[0]!.draw.issue).toBe('50');
    expect(cohort.every(({ draw }) => new Set(draw.numbers).size === 2)).toBe(true);
    expect(countForwardDraws(draws, 'prev@2026-01-31', 2)).toBe(50);
  });

  it('不少于 100 个前瞻样本且配对 Brier 显著优于两个基准时标注「显著优于」', () => {
    expect(isForwardModelBetter(evaluation())).toBe(true);
  });

  it('样本不足时不标注显著优势', () => {
    expect(isForwardModelBetter(evaluation({
      modelMetrics: { samples: 99, brier: 0.19, averageHits: 2.6, hitCounts: {} },
      pairedBrierVsFrequency: { mean: -0.01, se: 0.003, z: -3.34, n: 99 },
      pairedBrierVsUniform: { mean: -0.01, se: 0.003, z: -3.34, n: 99 },
    }))).toBe(false);
  });

  it('不显著或 Brier 更差时不标注显著优势', () => {
    expect(isForwardModelBetter(evaluation({
      pairedBrierVsFrequency: { mean: -0.001, se: 0.004, z: -0.25, n: 120 },
    }))).toBe(false);
    expect(isForwardModelBetter(evaluation({
      pairedBrierVsFrequency: { mean: 0.01, se: 0.004, z: 2.5, n: 120 },
    }))).toBe(false);
    expect(isForwardModelBetter(evaluation({
      pairedBrierVsUniform: { mean: 0.01, se: 0.004, z: 2.5, n: 120 },
    }))).toBe(false);
  });

  it('没有有效模型评分时不标注显著优势', () => {
    expect(isForwardModelBetter(evaluation({ modelMetrics: null }))).toBe(false);
  });
});
