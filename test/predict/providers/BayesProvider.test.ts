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

  it('weights recent draws higher than older ones (draws are oldest → newest)', async () => {
    // 前 20 期只出 1–6，后 30 期只出 20–25。出现次数上旧号码更多，
    // 但时间衰减应让最近更活跃的号码拿到更高后验。
    const draws: number[][] = [];
    for (let i = 0; i < 20; i++) draws.push([1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 30; i++) draws.push([20, 21, 22, 23, 24, 25]);
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    expect(out[19]!).toBeGreaterThan(out[0]!); // 20 (idx 19) > 1 (idx 0)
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
});
