// src/lib/lottery/covering.ts —— 覆盖设计（旋转矩阵）。
import { describe, it, expect } from 'vitest';
import {
  buildCoveringDesign,
  verifyCovering,
  CoveringError,
  MAX_POOL_SIZE,
} from '../../src/lib/lottery/covering';

describe('覆盖设计', () => {
  it('生成的注满足保证：池中开出 guarantee 个时，必有一注命中 hitTarget 个', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const design = buildCoveringDesign({
      pool,
      pickCount: 6,
      hitTarget: 4,
      guarantee: 6,
    });

    expect(design.verified).toBe(true);
    expect(design.coveredCount).toBe(design.universeSize);
    expect(design.totalBets).toBeGreaterThan(0);
    expect(design.totalBets).toBeLessThanOrEqual(design.exhaustiveBets);

    // 独立复核一遍（不依赖生成过程）
    expect(verifyCovering({ pool, pickCount: 6, hitTarget: 4, guarantee: 6 }, design.bets)).toBeNull();
  });

  it('注数显著少于全排列', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const design = buildCoveringDesign({
      pool,
      pickCount: 6,
      hitTarget: 4,
      guarantee: 6,
    });
    // 全排列 C(12,6) = 924
    expect(design.exhaustiveBets).toBe(924);
    expect(design.totalBets).toBeLessThan(design.exhaustiveBets);
  });

  it('每注都是池中的号码且个数正确', () => {
    const pool = [3, 8, 15, 19, 24, 27, 30];
    const design = buildCoveringDesign({ pool, pickCount: 3, hitTarget: 2, guarantee: 3 });
    for (const bet of design.bets) {
      expect(bet).toHaveLength(3);
      for (const n of bet) expect(pool).toContain(n);
    }
  });

  it('池子太小时目标不成立 → 报错（不静默返回垃圾）', () => {
    expect(() => buildCoveringDesign({
      pool: [1, 2, 3],
      pickCount: 3,
      hitTarget: 3,
      guarantee: 3,
    })).not.toThrow(); // 全排列即可覆盖

    expect(() => buildCoveringDesign({
      pool: [1, 2],
      pickCount: 3,
      hitTarget: 1,
      guarantee: 1,
    })).toThrow(CoveringError);
  });

  it('保证数小于目标命中数 → 报错', () => {
    expect(() => buildCoveringDesign({
      pool: [1, 2, 3, 4, 5, 6],
      pickCount: 3,
      hitTarget: 3,
      guarantee: 2,
    })).toThrow(CoveringError);
  });

  it('池子超过上限 → 报错并说明原因', () => {
    const pool = Array.from({ length: MAX_POOL_SIZE + 1 }, (_, i) => i + 1);
    expect(() => buildCoveringDesign({
      pool, pickCount: 6, hitTarget: 3, guarantee: 6,
    })).toThrow(/号码池最多/);
  });

  it('verifyCovering 能找出没被覆盖的保证集合', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8];
    // 只给一注，肯定覆盖不全
    const missing = verifyCovering(
      { pool, pickCount: 4, hitTarget: 3, guarantee: 4 },
      [[1, 2, 3, 4]],
    );
    expect(missing).not.toBeNull();
    expect(missing).toHaveLength(4);
  });

  it('结果是确定的（同样参数跑两次一样）', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8];
    const params = { pool, pickCount: 4, hitTarget: 3, guarantee: 4 };
    const a = buildCoveringDesign(params);
    const b = buildCoveringDesign(params);
    expect(a.bets).toEqual(b.bets);
  });

  it('返回 Schönheim / 体积理论下界，且实际注数 ≥ 下界', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const design = buildCoveringDesign({ pool, pickCount: 6, hitTarget: 4, guarantee: 6 });
    expect(design.lowerBound).toBeGreaterThanOrEqual(1);
    expect(design.totalBets).toBeGreaterThanOrEqual(design.lowerBound);
  });

  it('支持 14 个号的池（Gosper hack 枚举）', () => {
    const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
    const design = buildCoveringDesign({ pool, pickCount: 6, hitTarget: 3, guarantee: 5 });
    expect(design.verified).toBe(true);
    expect(design.totalBets).toBeLessThan(design.exhaustiveBets);
  });
});
