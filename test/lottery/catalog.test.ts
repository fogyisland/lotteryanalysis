// test/lottery/catalog.test.ts
//
// 彩票目录（src/lib/lottery/catalog.ts）是全站唯一的「彩票域」静态数据来源。
// 这个测试守住两件事：
//   1. 目录与采集注册表（src/lib/sources/registry.ts）不漂移；
//   2. 展示层（GAMES）与预测层（GAME_META）确实派生自目录，且号码范围一致。

import { describe, it, expect } from 'vitest';
import { CATALOG, getGameDefinition, mainNumberCount } from '../../src/lib/lottery/catalog';
import { GAMES, getGameMeta, getSpecialLabel } from '../../app/lib/games';
import { GAME_META } from '../../src/lib/predict/game-meta';
import { SOURCES } from '../../src/lib/sources/registry';

/** 注册表里每个彩种的数据源（去重且保持注册顺序）。 */
function registrySources(code: string): string[] {
  const seen: string[] = [];
  for (const source of SOURCES) {
    if (source.code !== code) continue;
    if (!seen.includes(source.source)) seen.push(source.source);
  }
  return seen;
}

describe('彩票目录', () => {
  it('包含 8 个彩种，代码唯一', () => {
    expect(CATALOG).toHaveLength(8);
    const codes = CATALOG.map((def) => def.code);
    expect(new Set(codes).size).toBe(8);
  });

  it('每个彩种的数据源与采集注册表一致', () => {
    for (const def of CATALOG) {
      expect(def.sources, `${def.code} 的 sources 应与注册表一致`).toEqual(registrySources(def.code));
    }
  });

  it('每个彩种的号码区间合法，特别号要么没有要么在主区之外', () => {
    for (const def of CATALOG) {
      expect(def.mainMax, `${def.code} 主区上界`).toBeGreaterThanOrEqual(def.mainMin);
      expect(def.mainCount, `${def.code} 主号个数`).toBeGreaterThan(0);
      if (def.special) {
        expect(def.special.max).toBeGreaterThanOrEqual(def.special.min);
        expect(def.special.count).toBeGreaterThan(0);
        expect(def.special.label.length).toBeGreaterThan(0);
      }
    }
  });

  it('七星彩主区是 0–9，特别号 0–14', () => {
    const qxc = getGameDefinition('qxc');
    expect(qxc).toBeDefined();
    expect(qxc!.mainMin).toBe(0);
    expect(qxc!.mainMax).toBe(9);
    expect(qxc!.mainCount).toBe(6);
    expect(qxc!.special).toEqual({ min: 0, max: 14, count: 1, label: '特别号' });
    expect(mainNumberCount(qxc!)).toBe(10);
  });

  it('数字型彩种的 0 是合法号码（3D/排列3/排列5/七星彩）', () => {
    for (const code of ['3d', 'pl3', 'pl5', 'qxc'] as const) {
      const def = getGameDefinition(code);
      expect(def, code).toBeDefined();
      expect(def!.mainMin, `${code} 主区下界应为 0`).toBe(0);
      expect(def!.mainMax, `${code} 主区上界应为 9`).toBe(9);
      expect(mainNumberCount(def!)).toBe(10);
    }
  });

  it('选号型彩种的主区从 1 起', () => {
    expect(getGameDefinition('ssq')).toMatchObject({ mainMin: 1, mainMax: 33, mainCount: 6 });
    expect(getGameDefinition('dlt')).toMatchObject({ mainMin: 1, mainMax: 35, mainCount: 5 });
    expect(getGameDefinition('qlc')).toMatchObject({ mainMin: 1, mainMax: 30, mainCount: 7 });
    expect(getGameDefinition('kl8')).toMatchObject({ mainMin: 1, mainMax: 80, mainCount: 20 });
  });

  it('未知彩种返回 undefined', () => {
    expect(getGameDefinition('not-a-game')).toBeUndefined();
  });
});

describe('派生层', () => {
  it('展示层 GAMES 与目录一一对应', () => {
    expect(GAMES).toHaveLength(CATALOG.length);
    for (const def of CATALOG) {
      const meta = getGameMeta(def.code);
      expect(meta, def.code).toBeDefined();
      expect(meta!.mainMin).toBe(def.mainMin);
      expect(meta!.mainMax).toBe(def.mainMax);
      expect(meta!.mainCount).toBe(def.mainCount);
      expect(meta!.hasSpecial).toBe(def.special !== null);
      expect(meta!.specialRange).toEqual(
        def.special ? { min: def.special.min, max: def.special.max } : undefined,
      );
    }
  });

  it('预测层 GAME_META 与目录一一对应', () => {
    for (const def of CATALOG) {
      const meta = GAME_META[def.code];
      expect(meta, def.code).toBeDefined();
      expect(meta.mainMin).toBe(def.mainMin);
      expect(meta.mainMax).toBe(def.mainMax);
      expect(meta.mainPick).toBe(def.mainCount);
      expect(meta.specialMin).toBe(def.special?.min ?? null);
      expect(meta.specialMax).toBe(def.special?.max ?? null);
      expect(meta.specialPick).toBe(def.special?.count ?? null);
      expect(meta.ruleRanges).toEqual(def.ruleRanges);
      expect(meta.baguaApplicable).toBe(def.baguaApplicable);
    }
  });

  it('两层的号码范围一致（避免七星彩 14 / 9 这类分裂）', () => {
    for (const def of CATALOG) {
      expect(getGameMeta(def.code)!.mainMax).toBe(GAME_META[def.code].mainMax);
      expect(getGameMeta(def.code)!.mainMin).toBe(GAME_META[def.code].mainMin);
    }
  });

  it('特别号称呼随目录变化', () => {
    expect(getSpecialLabel('ssq')).toBe('蓝球');
    expect(getSpecialLabel('dlt')).toBe('后区');
    expect(getSpecialLabel('qxc')).toBe('特别号');
    expect(getSpecialLabel('3d')).toBe('特别号码');
  });
});
