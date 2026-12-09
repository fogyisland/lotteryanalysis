// test/train/reproducible.test.ts
//
// 可复现训练：固定随机源。
import { describe, it, expect } from 'vitest';
import { deriveSeed, withSeededRandom } from '../../src/lib/train/reproducible';

describe('deriveSeed', () => {
  it('同样的输入得到同样的种子', () => {
    expect(deriveSeed('ssq|100|32|2026136@2026-11-29')).toBe(
      deriveSeed('ssq|100|32|2026136@2026-11-29'),
    );
  });

  it('输入不同 → 种子不同', () => {
    expect(deriveSeed('ssq|100|32|a')).not.toBe(deriveSeed('ssq|100|32|b'));
    expect(deriveSeed('ssq|100|32|a')).not.toBe(deriveSeed('ssq|30|32|a'));
    expect(deriveSeed('qxc|100|32|a')).not.toBe(deriveSeed('ssq|100|32|a'));
  });

  it('种子是 32 位无符号整数', () => {
    const seed = deriveSeed('任意输入');
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(seed).toBeLessThanOrEqual(0xffffffff);
  });
});

describe('withSeededRandom', () => {
  it('同种子产生同一串随机数', () => {
    const draw = (seed: number): number[] => {
      const out: number[] = [];
      withSeededRandom(seed, () => {
        for (let i = 0; i < 10; i++) out.push(Math.random());
      });
      return out;
    };
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
  });

  it('同步调用结束后还原 Math.random', () => {
    const before = Math.random;
    withSeededRandom(7, () => Math.random());
    expect(Math.random).toBe(before);
  });

  it('异步调用结束后也还原（fit 是异步的，提前还原等于没固定）', async () => {
    const before = Math.random;
    const values = await withSeededRandom(7, async () => {
      const out: number[] = [];
      await new Promise((resolve) => setTimeout(resolve, 10));
      out.push(Math.random());
      return out;
    });
    expect(values).toHaveLength(1);
    expect(Math.random).toBe(before);
  });

  it('异步期间用到的确实是种子化的随机数', async () => {
    const run = () => withSeededRandom(99, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return Math.random();
    });
    expect(await run()).toBe(await run());
  });
});
