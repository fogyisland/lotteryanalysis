/**
 * 彩种元数据（展示层）—— 由彩票目录 src/lib/lottery/catalog.ts 派生。
 *
 * 这里只做「目录 → 页面需要的形状」的转换，不再维护第二份彩种定义。
 * 号码范围统一是闭区间 [mainMin, mainMax]：
 *   双色球 1–33、3D/排列3/排列5 0–9、七星彩 0–9、快乐8 1–80、大乐透 1–35、七乐彩 1–30。
 */
import {
  CATALOG,
  type LotteryCategory,
  type LotteryGameCode,
} from '../../src/lib/lottery/catalog';

export type GameCode = LotteryGameCode;
export type GameCategory = LotteryCategory;

/** 特别号码（双色球蓝球 / 大乐透后区 / 七乐彩特别号 / 七星彩末位）的取值范围。 */
export interface SpecialRange {
  /** 最小值：七星彩末位可以是 0，其余彩种从 1 开始 */
  min: number;
  max: number;
}

export interface GameMeta {
  code: string;
  name: string;
  category: GameCategory;
  /** 主号码闭区间下界（数字型彩种为 0）。 */
  mainMin: number;
  /** 主号码闭区间上界。 */
  mainMax: number;
  hasSpecial: boolean;
  /** 主号码个数 */
  mainCount: number;
  /** 特别号码范围；无特别号的彩种为空 */
  specialRange?: SpecialRange;
  /** 特别号码的称呼（双色球蓝球 / 大乐透后区…），用于界面文案 */
  specialLabel?: string;
}

export const GAMES: GameMeta[] = CATALOG.map((def) => ({
  code: def.code,
  name: def.name,
  category: def.category,
  mainMin: def.mainMin,
  mainMax: def.mainMax,
  hasSpecial: def.special !== null,
  mainCount: def.mainCount,
  ...(def.special
    ? {
        specialRange: { min: def.special.min, max: def.special.max },
        specialLabel: def.special.label,
      }
    : {}),
}));

export function getGameMeta(code: string): GameMeta | undefined {
  return GAMES.find((g) => g.code === code);
}

/** 特别号码称呼，缺失时回落到通用文案 */
export function getSpecialLabel(code: string): string {
  return getGameMeta(code)?.specialLabel ?? '特别号码';
}
