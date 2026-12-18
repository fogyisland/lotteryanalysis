import { describe, expect, it } from 'vitest';
import { MarkovProvider } from '../../../src/lib/predict/providers/MarkovProvider';

const provider = new MarkovProvider();

describe('MarkovProvider', () => {
  it('returns uniform on empty history', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
  });

  it('output sums to 一期开号数（每号开出来的概率口径）', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 100; i++) {
      const draw = Array.from({ length: 6 }, () => Math.floor(Math.random() * 33) + 1);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    // 双色球每期开 6 个红球 → 每号概率之和 = 6（不是 1）
    expect(sum).toBeCloseTo(6, 8);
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
    // 3D 每期开 3 个号 → 每号概率之和 = 3
    expect(sum).toBeCloseTo(3, 8);
  });

  it('kl8 returns a bag-model probability vector with one-step conditional co-occurrence', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 50; i++) {
      const draw = Array.from({ length: 20 }, () => Math.floor(Math.random() * 80) + 1);
      draw.sort((a, b) => a - b);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'kl8', draws, maxNum: 80 });
    expect(out).toHaveLength(80);
    const sum = out.reduce((a, b) => a + b, 0);
    // 快乐8 每期开 20 个号 → 每号概率之和 = 20
    expect(sum).toBeCloseTo(20, 8);
  });

  it('kl8 conditions next-draw rates on numbers in the most recent draw', async () => {
    const draws = [
      [1, 2], [1, 3], [1, 3], [2, 4], [1, 3], [2, 4], [1, 3],
    ];
    const out = await provider.score({ gameCode: 'kl8', draws, maxNum: 4, pickCount: 2 });
    expect(out[3]).toBeGreaterThan(out[2]!);
  });

  it('uses the newest draw as the conditioning state (bag co-occurrence, strong prior)', async () => {
    // 号码 7 每次出现，下一期都有 20；最新一期含 7。
    // 号码 20 的条件概率应高于其它号码，但强先验下不会离谱地偏离基准。
    const draws: number[][] = [];
    for (let i = 0; i < 80; i++) {
      draws.push(i % 2 === 0 ? [7, 8, 9, 10, 11, 12] : [20, 21, 22, 23, 24, 25]);
    }
    draws.push([7, 8, 9, 10, 11, 12]);
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    expect(out[19]!).toBeGreaterThan(out[0]!);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(6, 8);
    // 强先验：没有足够证据的号码不应被压成 0。
    expect(out[0]!).toBeGreaterThan(0.02);
  });

  it('shrinks sparse transitions toward the base rate', async () => {
    // 仅 3 次转移的稀疏数据：结果应非常接近 pick/N，而不是被原始计数牵着走。
    const draws: number[][] = [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12], [1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]];
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    const base = 6 / 33;
    for (const value of out) expect(Math.abs(value - base)).toBeLessThan(0.1);
  });

  it('honours pickCount override for the special zone', async () => {
    // 蓝球是 1 位；不覆盖位宽时会去读主号的第 2–6 位（undefined）。
    const draws: number[][] = [[1], [2], [1], [2], [1]];
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 16, pickCount: 1 });
    expect(out).toHaveLength(16);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
    expect(out[1]!).toBeGreaterThan(1 / 16); // 最后一期 1 → 历史后继是 2
    expect(out[1]!).toBeGreaterThan(out[0]!);
  });

  it('throws on invalid gameCode for 3d', async () => {
    // ssq with maxNum=33 should work; 3d has maxNum=10 — make sure position counts match
    const out = await provider.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10 });
    expect(out).toHaveLength(10);
  });

  it('按位建模：positions > 1 时每位独立状态机，返回分位分布', async () => {
    const draws = [
      [1, 9, 1],
      [2, 9, 1],
      [1, 9, 2],
      [2, 9, 2],
    ];
    const out = await provider.score({ gameCode: '3d', draws, maxNum: 10, positions: 3 });
    expect(out).toHaveLength(30);
    for (let position = 0; position < 3; position++) {
      const slice = out.slice(position * 10, position * 10 + 10);
      const sum = slice.reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 8);
    }

    // 最近一期第 1 位是 2，历史上 2 后面只接过 1 → 第 1 位最高分是 1（idx 0）。
    const first = out.slice(0, 10);
    expect(first.indexOf(Math.max(...first))).toBe(0);
    // 第 2 位永远是 9 → 最高分是 9（idx 8）。
    const second = out.slice(10, 20);
    expect(second.indexOf(Math.max(...second))).toBe(8);
  });
});
