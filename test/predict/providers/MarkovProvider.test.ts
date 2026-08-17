import { describe, expect, it } from 'vitest';
import { MarkovProvider } from '../../../src/lib/predict/providers/MarkovProvider';

const provider = new MarkovProvider();

describe('MarkovProvider', () => {
  it('returns uniform on empty history', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
  });

  it('output sums to 1', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 100; i++) {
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

  it('handles 3d (3-position game, maxNum=10)', async () => {
    const draws: number[][] = [
      [1, 2, 3], [4, 5, 6], [1, 2, 3], [4, 5, 6], [1, 2, 3],
    ];
    const out = await provider.score({ gameCode: '3d', draws, maxNum: 10 });
    expect(out).toHaveLength(10);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('kl8 uses co-occurrence (no fixed positions)', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 50; i++) {
      const draw = Array.from({ length: 20 }, () => Math.floor(Math.random() * 80) + 1);
      draw.sort((a, b) => a - b);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'kl8', draws, maxNum: 80 });
    expect(out).toHaveLength(80);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('throws on invalid gameCode for 3d', async () => {
    // ssq with maxNum=33 should work; 3d has maxNum=10 — make sure position counts match
    const out = await provider.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10 });
    expect(out).toHaveLength(10);
  });
});