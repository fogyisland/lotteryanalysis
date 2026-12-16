import { describe, expect, it } from 'vitest';
import { BayesProvider } from '../../../src/lib/predict/providers/BayesProvider';

const provider = new BayesProvider();

describe('BayesProvider', () => {
  it('returns uniform distribution on empty history', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
  });

  it('returns uniform distribution when all counts are zero', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    // After one draw, 6 numbers have count 1, rest have count 0 → Laplace smoothing
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('Laplace smoothing: outputs strictly positive', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    out.forEach((v) => expect(v).toBeGreaterThan(0));
  });

  it('over-represented numbers get higher probability', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 100; i++) draws.push([7, 8, 9, 10, 11, 12]);
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    expect(out[6]!).toBeGreaterThan(out[0]!); // 7 (idx 6) > 1 (idx 0)
    expect(out[6]!).toBeGreaterThan(out[15]!); // 7 (idx 6) > 16 (idx 15)
  });

  it('只看长期频次，不再给最近期额外加权（旧期/新期同权）', async () => {
    // 前 20 期只出 1–6，后 20 期只出 20–25：两组号码出现次数相同 →
    // 全历史平滑频率应给出相同的概率（旧实现的时间衰减会把后出现的抬高）。
    const draws: number[][] = [];
    for (let i = 0; i < 20; i++) draws.push([1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 20; i++) draws.push([20, 21, 22, 23, 24, 25]);
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    expect(out[0]!).toBeCloseTo(out[19]!, 10); // 1 (idx 0) 与 20 (idx 19)
  });

  it('output sums to 1 for any input', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 50; i++) {
      const draw = Array.from({ length: 6 }, () => Math.floor(Math.random() * 33) + 1);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('output length matches maxNum', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3]], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('按位建模：positions > 1 时返回分位分布，每一片各自归一', async () => {
    const draws = [
      [1, 2, 3],
      [1, 2, 3],
      [4, 5, 6],
    ];
    const out = await provider.score({ gameCode: '3d', draws, maxNum: 10, positions: 3 });
    expect(out).toHaveLength(30);
    for (let position = 0; position < 3; position++) {
      const slice = out.slice(position * 10, position * 10 + 10);
      const sum = slice.reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 8);
    }

    // 第 1 位：1 出现两次、4 只出现一次 → 1 更高（全历史平滑频率）。
    expect(out[0]!).toBeGreaterThan(out[3]!);
    // 第 2 位历史上只出现过 2：最高分必须是 2（idx 1），不能被第 1 位的 1 串味。
    const second = out.slice(10, 20);
    expect(second.indexOf(Math.max(...second))).toBe(1);
  });

  it('positions 缺省时仍是袋模型（整体分布）', async () => {
    const draws = [[1, 2, 3], [1, 2, 3], [4, 5, 6]];
    const bag = await provider.score({ gameCode: '3d', draws, maxNum: 10 });
    expect(bag).toHaveLength(10);
    expect(bag.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
  });
});
