// src/lib/predict/game-meta.ts
//
// 预测引擎的彩种分区定义 —— 由彩票目录 src/lib/lottery/catalog.ts 派生。
//
// `mainMin` / `specialMin` 是号码的真实下界：数字型彩种（3D/排列3/排列5/七星彩）
// 的 0 是合法号码，不能按 1 起算；双色球蓝球、大乐透后区等从 1 起。
// `mainMax` / `specialMax` 是真实上界，与目录里的闭区间语义一致。

import { CATALOG, type LotteryGameCode } from '../lottery/catalog';
import type { RuleRanges } from './types';

export interface GameMeta {
  mainMin: number;
  mainMax: number;
  mainPick: number;
  /**
   * 允许的「一注几个号」（快乐8 的选一…选十）；null = 一注固定 mainPick 个号。
   *
   * 快乐8 每期开 20 个号，但**一注**只能选 1–10 个（选十中十 500 万）——
   * 预测必须按玩法出注，不能直接给 20 个号。
   */
  pickOptions: number[] | null;
  /** 默认玩法（一注几个号）。 */
  defaultPick: number;
  specialMin: number | null;
  specialMax: number | null;
  specialPick: number | null;
  ruleRanges: RuleRanges | null;
  baguaApplicable: boolean;
  /**
   * 主号是否允许重复（数字型彩种为 true）。
   *
   * 组选玩法下同一注里可以出现相同数字（3D 的「1 1 2」是组选3 型），
   * 所以数字型彩种不能套用「一注内号码互异」的约束。
   */
  allowRepeats: boolean;
  /** 主号是否按位（直选）：3D / 排列3 / 排列5 / 七星彩。 */
  positional: boolean;
  /** 是否支持组选玩法；false 时数字型彩种强制按位（排列5 / 七星彩）。 */
  groupPlay: boolean;
  /** 特别号与主号互斥（七乐彩特别号从剩余号码里摇出）。 */
  specialExcludesMain: boolean;
}

function toGameMeta(def: (typeof CATALOG)[number]): GameMeta {
  const pickOptions = def.pickOptions ? [...def.pickOptions].sort((a, b) => a - b) : null;
  return {
    mainMin: def.mainMin,
    mainMax: def.mainMax,
    mainPick: def.mainCount,
    pickOptions,
    defaultPick: def.defaultPick ?? (pickOptions ? pickOptions[pickOptions.length - 1]! : def.mainCount),
    specialMin: def.special?.min ?? null,
    specialMax: def.special?.max ?? null,
    specialPick: def.special?.count ?? null,
    ruleRanges: def.ruleRanges,
    baguaApplicable: def.baguaApplicable,
    allowRepeats: def.allowRepeats ?? false,
    positional: def.positional ?? false,
    groupPlay: def.groupPlay ?? false,
    specialExcludesMain: def.specialExcludesMain ?? false,
  };
}

const META_BY_CODE = new Map<string, GameMeta>(CATALOG.map((def) => [def.code, toGameMeta(def)]));

function metaOf(code: LotteryGameCode): GameMeta {
  const meta = META_BY_CODE.get(code);
  if (!meta) throw new Error(`彩票目录缺少彩种 ${code} 的预测元数据`);
  return meta;
}

/** 8 个彩种的预测元数据。键与彩票目录一一对应。 */
/**
 * 一注几个号（投注口径）。
 *
 * 快乐8 每期开 20 个号，但**一注**只能选 1–10 个（选十中十 500 万）——
 * 目录里的 mainPick 是**开奖**个数，直接拿来出注会给出「选 20 个号」这种
 * 规则上买不到的票。所以这类彩种按玩法出注，其余彩种就是 mainPick。
 */
export function resolveBetPickCount(meta: GameMeta, requested?: number): number {
  if (!meta.pickOptions || meta.pickOptions.length === 0) return meta.mainPick;
  if (requested !== undefined && meta.pickOptions.includes(requested)) return requested;
  return meta.defaultPick;
}

export const GAME_META: Record<LotteryGameCode, GameMeta> = {
  ssq: metaOf('ssq'),
  '3d': metaOf('3d'),
  qlc: metaOf('qlc'),
  kl8: metaOf('kl8'),
  dlt: metaOf('dlt'),
  pl3: metaOf('pl3'),
  pl5: metaOf('pl5'),
  qxc: metaOf('qxc'),
};
