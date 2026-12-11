import { describe, expect, it } from 'vitest';
import { generateTopCombinations, permutationCount } from '../../src/lib/predict/combinator';

describe('permutationCount', () => {
  it('按重数算排列数（组选形态的覆盖宽度）', () => {
    expect(permutationCount([1, 2, 3])).toBe(6);   // 组选6
    expect(permutationCount([1, 1, 2])).toBe(3);   // 组选3
    expect(permutationCount([1, 1, 1])).toBe(1);   // 豹子
    expect(permutationCount([1, 2])).toBe(2);
    expect(permutationCount([])).toBe(1);
  });
});

describe('generateTopCombinations', () => {
  const N = 33;

  it('returns top N combos sorted by finalScore desc', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, []);
    expect(out).toHaveLength(5);
    for (let i = 0; i < out.length - 1; i++) {
      expect(out[i]!.finalScore).toBeGreaterThanOrEqual(out[i + 1]!.finalScore);
    }
  });

  it('returns combos of correct length', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3, []);
    out.forEach((c) => expect(c.combo).toHaveLength(6));
  });

  it('combos contain unique numbers', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, []);
    out.forEach((c) => {
      const set = new Set(c.combo);
      expect(set.size).toBe(c.combo.length);
    });
  });

  it('数字型彩种（allowRepeats）允许同号，且按多重集去重', () => {
    // 0–9 池，强烈偏向号码 3 → 组选下最该出的是 [3,3,3]
    const scores = new Array(10).fill(0.001);
    scores[3] = 0.9;
    const out = generateTopCombinations(
      scores, 3, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3, [], 100, 0, true,
    );
    expect(out.length).toBeGreaterThan(0);
    // 允许同号时，最高分的组合应能取到三个 3
    expect(out[0]!.combo).toEqual([3, 3, 3]);
    // 同一多重集不重复出现
    const keys = out.map((c) => [...c.combo].sort((a, b) => a - b).join(','));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('默认（allowRepeats=false）仍然一注内号码互异', () => {
    const scores = new Array(10).fill(0.001);
    scores[3] = 0.9;
    const out = generateTopCombinations(
      scores, 3, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3, [], 100, 0,
    );
    out.forEach((c) => {
      expect(new Set(c.combo).size).toBe(c.combo.length);
    });
  });

  it('均匀模型下优先给组选6（三个不同的号），不是概率最低的豹子', () => {
    // 每个号概率相同 → 组选6（6 种排列）的概率是豹子（1 种）的 6 倍
    const scores = new Array(10).fill(0.1);
    const out = generateTopCombinations(
      scores, 3, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, [], 100, 0, true,
    );
    expect(out.length).toBe(5);
    // 每一注都应该是三个不同的号
    for (const combo of out) {
      expect(new Set(combo.combo).size).toBe(3);
    }
  });

  it('all numbers in [1, maxNum]', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, []);
    out.forEach((c) => c.combo.forEach((n) => {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(N);
    }));
  });

  it('higher input scores produce higher finalScore', () => {
    const lowScores = new Array(N).fill(0.01);
    const highScores = new Array(N).fill(0.05);
    const low = generateTopCombinations(lowScores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3, []);
    const high = generateTopCombinations(highScores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3, []);
    expect(high[0]!.finalScore).toBeGreaterThan(low[0]!.finalScore);
  });

  it('applies rule penalties for out-of-range combos', () => {
    // Force top picks to be [1,2,3,4,5,6] which violates sumRange [80, 120]
    const biased = new Array(N).fill(0.001);
    for (let i = 0; i < 6; i++) biased[i] = 0.2;
    const out = generateTopCombinations(
      biased, 6,
      { sumRange: [80, 120] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      1,
      []
    );
    expect(out[0]!.combo).toEqual([1, 2, 3, 4, 5, 6]);
    expect(out[0]!.penalties.length).toBeGreaterThan(0);
    expect(out[0]!.finalScore).toBeLessThan(out[0]!.partialScore);
  });

  it('supports numberOffset=0 for digit games (0 is a legal number)', () => {
    const scores = new Array(10).fill(0.1);
    const out = generateTopCombinations(
      scores, 3, null,
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      3, [], 100, 0
    );
    expect(out).toHaveLength(3);
    out.forEach((c) => {
      expect(c.combo).toHaveLength(3);
      c.combo.forEach((n) => {
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(9);
      });
    });
  });

  it('respects beamWidth parameter', () => {
    const scores = new Array(N).fill(1 / N);
    const wide = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, [], 200);
    const narrow = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, [], 10);
    // Both should produce 5 results; correctness may differ
    expect(wide).toHaveLength(5);
    expect(narrow).toHaveLength(5);
  });
});
