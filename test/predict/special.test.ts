import { describe, expect, it } from 'vitest';
import {
  computeSpecialCorrelation,
  getSpecialZone,
  pickSpecialForMain,
  predictSpecial,
  specialExpectedHits,
} from '../../src/lib/predict/special';
import type { SpecialZone } from '../../src/lib/predict/special';
import type { SpecialResult, WeightConfig } from '../../src/lib/predict/types';

const SSQ_ZONE: SpecialZone = { min: 1, max: 16, pickCount: 1, label: '蓝球' };

const CONFIG: WeightConfig = {
  mode: 'manual',
  manual: { bayes: 0.5, markov: 0.3, dl: 0.2 },
  temperature: 1.0,
  lambdaSmooth: 0.05,
  ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
  topN: 5,
};

function ssqRows(count: number, special: number): { main: number[][]; special: number[][] } {
  const main: number[][] = [];
  const specialDraws: number[][] = [];
  for (let i = 0; i < count; i++) {
    const offset = (i % 20) + 1;
    main.push([offset, offset + 1, offset + 2, offset + 3, offset + 4, offset + 5].map((n) => ((n - 1) % 33) + 1));
    specialDraws.push([special]);
  }
  return { main, special: specialDraws };
}

describe('getSpecialZone', () => {
  it('returns the special zone for games with a special ball', () => {
    expect(getSpecialZone('ssq')).toMatchObject({ min: 1, max: 16, pickCount: 1 });
    expect(getSpecialZone('dlt')).toMatchObject({ min: 1, max: 12, pickCount: 2 });
  });

  it('returns null for games without a special ball', () => {
    expect(getSpecialZone('3d')).toBeNull();
    expect(getSpecialZone('kl8')).toBeNull();
  });
});

describe('computeSpecialCorrelation', () => {
  const specialDraws = [[1], [1], [2], [8], [5]];
  const mainDraws = [
    [1, 2, 3, 4, 5, 6],
    [7, 8, 9, 10, 11, 12],
    [1, 3, 5, 7, 9, 11],
    [2, 4, 6, 8, 10, 12],
    [1, 2, 4, 8, 16, 32],
  ];

  it('counts odd/even and small/large with the documented split', () => {
    const result = computeSpecialCorrelation(specialDraws, mainDraws, SSQ_ZONE);
    expect(result.totalDraws).toBe(5);
    expect(result.odd).toBe(3);
    expect(result.even).toBe(2);
    expect(result.center).toBe(8);
    expect(result.small).toBe(5);
    expect(result.large).toBe(0);
  });

  it('detects repeats and parity sync with the main numbers', () => {
    const result = computeSpecialCorrelation(specialDraws, mainDraws, SSQ_ZONE);
    expect(result.repeatDraws).toBe(1);
    expect(result.parityTotal).toBe(5);
    expect(result.paritySync).toBe(5);
  });

  it('orders transitions and computes per-number stats', () => {
    const result = computeSpecialCorrelation(specialDraws, mainDraws, SSQ_ZONE);
    expect(result.transitions.map((t) => `${t.from}->${t.to}`)).toEqual([
      '1->1', '1->2', '2->8', '8->5',
    ]);

    const one = result.values.find((v) => v.num === 1)!;
    expect(one.count).toBe(2);
    expect(one.lastSeenDrawsAgo).toBe(3);
    // (1+2+3+4+5+6) 与 (7+8+9+10+11+12) 的均值 = (21 + 57) / 2
    expect(one.avgMainSum).toBeCloseTo(39, 6);

    const five = result.values.find((v) => v.num === 5)!;
    expect(five.count).toBe(1);
    expect(five.lastSeenDrawsAgo).toBe(0);
  });
});

describe('predictSpecial', () => {
  it('returns null when the special history is too short', async () => {
    const { main, special } = ssqRows(9, 5);
    expect(await predictSpecial('ssq', CONFIG, special, main)).toBeNull();
  });

  it('predicts the dominant ssq blue ball and sums to 1', async () => {
    const { main, special } = ssqRows(30, 5);
    const result = await predictSpecial('ssq', CONFIG, special, main);
    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.label).toBe('蓝球');
    expect(result.perNumberScores).toHaveLength(16);
    expect(result.topPicks).toEqual([5]);
    const sum = result.perNumberScores.reduce((acc, row) => acc + row.score, 0);
    expect(sum).toBeCloseTo(1, 8);
    expect(result.correlation.totalDraws).toBe(30);
  });

  it('keeps 0 as a legal qxc special number', async () => {
    const draws = Array.from({ length: 20 }, () => [0]);
    const main = Array.from({ length: 20 }, () => [0, 1, 2, 3, 4, 5]);
    const result = await predictSpecial('qxc', CONFIG, draws, main);
    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.min).toBe(0);
    expect(result.label).toBe('特别号');
    expect(result.perNumberScores).toHaveLength(15);
    expect(result.topPicks).toEqual([0]);
  });
});

describe('pickSpecialForMain', () => {
  function makeResult(): SpecialResult {
    const perNumberScores = [
      { num: 1, score: 0.4 },
      { num: 2, score: 0.3 },
      { num: 3, score: 0.1 },
      { num: 4, score: 0.2 },
    ];
    return {
      label: '特别号',
      min: 1,
      max: 4,
      pickCount: 1,
      perNumberScores,
      topPicks: [1],
      weightsUsed: { bayes: 0.5, markov: 0.5 },
      providerVersions: { bayes: 'v1', markov: 'v1' },
      correlation: computeSpecialCorrelation([[1], [2]], [[1, 2], [3, 4]], SSQ_ZONE),
    };
  }

  it('不互斥的彩种直接沿用 topPicks', () => {
    expect(pickSpecialForMain([1, 2, 3], makeResult(), false)).toEqual([1]);
  });

  it('互斥的彩种（七乐彩）撞号时顺延到下一个最高分', () => {
    const result = makeResult();
    // 主号已经用了 1（topPicks[0]），应顺延到评分次高的 2。
    expect(pickSpecialForMain([1, 5, 6], result, true)).toEqual([2]);
    // 主号用了 1 和 2 → 顺延到 4（评分 0.2 > 0.1）。
    expect(pickSpecialForMain([1, 2], result, true)).toEqual([4]);
  });
});

describe('specialExpectedHits', () => {
  it('蓝球（pickCount=1）：份额 × 1 = 开出概率', () => {
    const result = {
      pickCount: 1,
      topPicks: [1],
      perNumberScores: [
        { num: 1, score: 0.25 },
        { num: 2, score: 0.15 },
      ],
    };
    expect(specialExpectedHits(result)).toBeCloseTo(0.25, 10);
  });

  it('大乐透后区（pickCount=2）：份额 × 2 才是每号开出概率', () => {
    const result = {
      pickCount: 2,
      topPicks: [1, 2],
      perNumberScores: [
        { num: 1, score: 0.2 },
        { num: 2, score: 0.1 },
      ],
    };
    // 两个号各自开出的概率 = 0.2 × 2 和 0.1 × 2，合计 0.6。
    expect(specialExpectedHits(result)).toBeCloseTo(0.6, 10);
  });
});
