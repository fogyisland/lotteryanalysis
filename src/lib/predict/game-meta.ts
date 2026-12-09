import type { GameCode } from '../../../app/lib/games';
import type { RuleRanges } from './types';

/**
 * 预测引擎的彩种分区定义。
 *
 * `mainMin` / `specialMin` 是号码的真实下界：数字型彩种（3D/排列3/排列5/七星彩）
 * 的 0 是合法号码，不能按 1 起算；双色球蓝球、大乐透后区等从 1 起。
 */
export interface GameMeta {
  mainMin: number;
  mainMax: number;
  mainPick: number;
  specialMin: number | null;
  specialMax: number | null;
  specialPick: number | null;
  ruleRanges: RuleRanges | null;
  baguaApplicable: boolean;
}

export const GAME_META: Record<GameCode, GameMeta> = {
  ssq: {
    mainMin: 1, mainMax: 33, mainPick: 6,
    specialMin: 1, specialMax: 16, specialPick: 1,
    ruleRanges: {
      hotColdRatio: [2, 4],
      oddEven: [2, 4],
      sumRange: [80, 120],
      span: [18, 28],
    },
    baguaApplicable: false,
  },
  dlt: {
    mainMin: 1, mainMax: 35, mainPick: 5,
    specialMin: 1, specialMax: 12, specialPick: 2,
    ruleRanges: {
      hotColdRatio: [1, 4],
      oddEven: [1, 4],
      sumRange: [60, 110],
      span: [15, 30],
    },
    baguaApplicable: false,
  },
  '3d': {
    mainMin: 0, mainMax: 9, mainPick: 3,
    specialMin: null, specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl3: {
    mainMin: 0, mainMax: 9, mainPick: 3,
    specialMin: null, specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl5: {
    mainMin: 0, mainMax: 9, mainPick: 5,
    specialMin: null, specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 45], span: [0, 9] },
    baguaApplicable: true,
  },
  qxc: {
    // 七星彩：前 6 位是 0–9 的数字，第 7 位（特别号）范围 0–14。
    mainMin: 0, mainMax: 9, mainPick: 6,
    specialMin: 0, specialMax: 14, specialPick: 1,
    ruleRanges: { sumRange: [0, 54], span: [0, 9] },
    baguaApplicable: true,
  },
  kl8: {
    mainMin: 1, mainMax: 80, mainPick: 20,
    specialMin: null, specialMax: null, specialPick: null,
    ruleRanges: null,
    baguaApplicable: false,
  },
  qlc: {
    mainMin: 1, mainMax: 30, mainPick: 7,
    specialMin: 1, specialMax: 30, specialPick: 1,
    ruleRanges: { sumRange: [50, 130], span: [15, 28] },
    baguaApplicable: false,
  },
};
