// src/lib/predict/match.ts —— 多重集命中判定（组选语义）。
import { describe, expect, it } from 'vitest';
import { multisetHitCount, multisetMissed } from '../../src/lib/predict/match';

describe('多重集命中判定', () => {
  it('号码互异时与集合判定等价（双色球口径不变）', () => {
    expect(multisetHitCount([1, 2, 3, 4, 5, 6], [1, 2, 3, 7, 8, 9])).toBe(3);
    expect(multisetHitCount([1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6])).toBe(6);
    expect(multisetHitCount([1, 2, 3], [4, 5, 6])).toBe(0);
  });

  it('组选3：重复位对上了才算命中', () => {
    // 预测 [1,1,2]，实际 [1,2,1] → 同一注（组选），命中 3 个
    expect(multisetHitCount([1, 1, 2], [1, 2, 1])).toBe(3);
    // 预测 [1,1,2]，实际 [1,2,3] → 实际是组选6，重复位没对上 → 只命中 2 个
    expect(multisetHitCount([1, 1, 2], [1, 2, 3])).toBe(2);
    // 预测 [1,2,3]，实际 [1,1,2] → 同上，不是组选命中
    expect(multisetHitCount([1, 2, 3], [1, 1, 2])).toBe(2);
  });

  it('漏掉的号码按多重集差集算', () => {
    // 预测 [1,1,2]，实际 [1,2,2] → 漏一个 2
    expect(multisetMissed([1, 1, 2], [1, 2, 2])).toEqual([2]);
    // 号码互异时就是普通的差集
    expect(multisetMissed([1, 2, 3], [1, 2, 3])).toEqual([]);
    expect(multisetMissed([1, 2, 3], [2, 3, 4])).toEqual([4]);
  });

  it('空输入不炸', () => {
    expect(multisetHitCount([], [1, 2, 3])).toBe(0);
    expect(multisetHitCount([1, 2, 3], [])).toBe(0);
    expect(multisetMissed([], [1, 2])).toEqual([1, 2]);
  });
});
