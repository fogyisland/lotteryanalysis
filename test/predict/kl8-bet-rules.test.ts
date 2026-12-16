// 快乐8 的投注口径：一注 1–10 个号（选一…选十），不是 20 个。
//
// 为什么：快乐8 每期**开** 20 个号，但**一注**只能选 1–10 个
// （选十中十 500 万），没有「选二十」这个玩法。
// 之前目录里的 mainCount=20 被直接当成一注的号码个数 → 预测给出
// 「选 20 个号」的票，规则上买不到（复式更离谱）。
import { describe, it, expect } from 'vitest';
import { GAME_META } from '../../src/lib/predict/game-meta';
import { getGameDefinition } from '../../src/lib/lottery/catalog';
import { resolveBetPickCount } from '../../src/lib/predict/run-predict';

describe('快乐8 的玩法（选一…选十）', () => {
  it('目录里给出了合法的注数与默认玩法', () => {
    const meta = GAME_META.kl8;
    expect(meta.pickOptions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(meta.defaultPick).toBe(10);
  });

  it('开奖仍是 20 个号（模型区不变）', () => {
    // mainCount 是**开奖**口径，不能因为投注是 1–10 就改成 10 ——
    // 模型统计的仍然是每期开出的 20 个号。
    expect(getGameDefinition('kl8')?.mainCount).toBe(20);
    expect(GAME_META.kl8.mainPick).toBe(20);
  });

  it('出注按玩法来：默认选十，指定就按指定', () => {
    const meta = GAME_META.kl8;
    expect(resolveBetPickCount(meta)).toBe(10);
    expect(resolveBetPickCount(meta, 3)).toBe(3);
    expect(resolveBetPickCount(meta, 1)).toBe(1);
  });

  it('非法注数回退默认玩法（不生成买不到的票）', () => {
    const meta = GAME_META.kl8;
    expect(resolveBetPickCount(meta, 20)).toBe(10);
    expect(resolveBetPickCount(meta, 0)).toBe(10);
    expect(resolveBetPickCount(meta, 99)).toBe(10);
  });

  it('没有玩法选项的彩种仍按目录注数出注（双色球 6 个）', () => {
    const ssq = GAME_META.ssq;
    expect(ssq.pickOptions).toBeNull();
    expect(resolveBetPickCount(ssq)).toBe(6);
    // 就算传了也忽略（没有「选几」这个维度）
    expect(resolveBetPickCount(ssq, 3)).toBe(6);
  });
});
