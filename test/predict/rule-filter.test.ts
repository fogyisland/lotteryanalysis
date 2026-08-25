import { describe, expect, it } from 'vitest';
import { computePenalties } from '../../src/lib/predict/rule-filter';

describe('computePenalties', () => {
  it('returns empty array when ranges is null', () => {
    const out = computePenalties([1, 2, 3], [], null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    expect(out).toEqual([]);
  });

  it('returns zero violation for in-range combo', () => {
    const draws = Array.from({ length: 30 }, () => [1, 2, 3, 4, 5, 6]);
    // combo is in-range for all rules given the toy draws (hot={1} so [0,1] avoids violation)
    const out = computePenalties(
      [10, 11, 12, 13, 14, 15],
      draws,
      { hotColdRatio: [0, 1], oddEven: [2, 4], sumRange: [70, 80], span: [5, 10] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    out.forEach((p) => expect(p.violation).toBeLessThanOrEqual(0.01));
  });

  it('returns positive violation for out-of-range sumRange', () => {
    const draws: number[][] = [];
    const out = computePenalties(
      [1, 2, 3, 4, 5, 6], // sum = 21, far below 80
      draws,
      { sumRange: [80, 120] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    expect(out.length).toBe(1);
    expect(out[0]!.rule).toBe('sumRange');
    expect(out[0]!.violation).toBeGreaterThan(0);
  });

  it('penalty weighted = violation * weight', () => {
    // all even → oddCount = 0, range [3,3] → violation = (3-0)/1 = 3
    const out = computePenalties(
      [2, 4, 6, 8, 10, 12],
      [],
      { oddEven: [3, 3] },
      { hotColdRatio: 1, oddEven: 2, sumRange: 1, span: 1 }
    );
    expect(out[0]!.rule).toBe('oddEven');
    expect(out[0]!.weighted).toBeCloseTo(out[0]!.violation * 2, 10);
  });

  it('penalty scales with distance from range', () => {
    const close = computePenalties([5, 6, 7, 8, 9, 10], [], { sumRange: [80, 120] }, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    const far = computePenalties([1, 2, 3, 4, 5, 6], [], { sumRange: [80, 120] }, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    expect(far[0]!.violation).toBeGreaterThan(close[0]!.violation);
  });

  it('hotColdRatio correctly identifies recent hot numbers', () => {
    // 30 draws always include 1,2,3; never 30,31,32
    const draws = Array.from({ length: 30 }, () => [1, 2, 3, 4, 5, 6]);
    // combo has 0 hot numbers (hot={1}); range [0,1] allows that → no violation
    const combo = [10, 20, 25, 30, 31, 32];
    const out = computePenalties(
      combo,
      draws,
      { hotColdRatio: [0, 1] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    expect(out.length).toBe(0);
  });
});