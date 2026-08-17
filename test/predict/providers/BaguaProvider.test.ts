import { describe, expect, it } from 'vitest';
import { BaguaProvider } from '../../../src/lib/predict/providers/BaguaProvider';

describe('BaguaProvider', () => {
  it('returns 9-number output for digit games', async () => {
    const p = new BaguaProvider();
    const out = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    expect(out).toHaveLength(9); // 1-9 only
    out.forEach((v) => expect(v).toBeGreaterThanOrEqual(0));
  });

  it('throws for non-digit games (ssq)', async () => {
    const p = new BaguaProvider();
    await expect(
      p.score({ gameCode: 'ssq', draws: [], maxNum: 33 })
    ).rejects.toThrow(/not applicable/i);
  });

  it('throws for non-digit games (dlt)', async () => {
    const p = new BaguaProvider();
    await expect(
      p.score({ gameCode: 'dlt', draws: [], maxNum: 35 })
    ).rejects.toThrow(/not applicable/i);
  });

  it('output sums to ≤ 1 (Bagua is recommendation, not prob)', async () => {
    const p = new BaguaProvider();
    const out = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(0);
    expect(sum).toBeLessThanOrEqual(1.0001);
  });

  it('respects custom date input', async () => {
    const p = new BaguaProvider();
    const springDate = new Date('2026-03-15T12:00:00Z'); // spring
    const winterDate = new Date('2026-12-15T12:00:00Z'); // winter
    const spring = await p.score({ gameCode: '3d', draws: [], maxNum: 10 }, springDate);
    const winter = await p.score({ gameCode: '3d', draws: [], maxNum: 10 }, winterDate);
    expect(spring).toHaveLength(9);
    expect(winter).toHaveLength(9);
    // Wood-hot digits (3,4) should differ between spring and winter; just check
    // that the distributions are not identical
    expect(spring).not.toEqual(winter);
  });

  it('top picks helper returns N numbers sorted by score', async () => {
    const p = new BaguaProvider();
    const scores = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    const top3 = p.topPicks(scores, 3);
    expect(top3).toHaveLength(3);
    // Should be sorted descending
    expect(top3[0]!.score).toBeGreaterThanOrEqual(top3[1]!.score);
    expect(top3[1]!.score).toBeGreaterThanOrEqual(top3[2]!.score);
  });
});
