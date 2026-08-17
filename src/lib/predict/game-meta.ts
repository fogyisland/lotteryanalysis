import type { GameCode } from '../../../app/lib/games';
import type { RuleRanges } from './types';

export interface GameMeta {
  mainMax: number;
  mainPick: number;
  specialMax: number | null;
  specialPick: number | null;
  ruleRanges: RuleRanges | null;
  baguaApplicable: boolean;
}

export const GAME_META: Record<GameCode, GameMeta> = {
  ssq: {
    mainMax: 33, mainPick: 6,
    specialMax: 16, specialPick: 1,
    ruleRanges: {
      hotColdRatio: [2, 4],
      oddEven: [2, 4],
      sumRange: [80, 120],
      span: [18, 28],
    },
    baguaApplicable: false,
  },
  dlt: {
    mainMax: 35, mainPick: 5,
    specialMax: 12, specialPick: 2,
    ruleRanges: {
      hotColdRatio: [1, 4],
      oddEven: [1, 4],
      sumRange: [60, 110],
      span: [15, 30],
    },
    baguaApplicable: false,
  },
  '3d': {
    mainMax: 10, mainPick: 3,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl3: {
    mainMax: 10, mainPick: 3,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl5: {
    mainMax: 10, mainPick: 5,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 45], span: [0, 9] },
    baguaApplicable: true,
  },
  qxc: {
    mainMax: 14, mainPick: 7,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 91], span: [0, 13] },
    baguaApplicable: true,
  },
  kl8: {
    mainMax: 80, mainPick: 20,
    specialMax: null, specialPick: null,
    ruleRanges: null,
    baguaApplicable: false,
  },
  qlc: {
    mainMax: 30, mainPick: 7,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [50, 130], span: [15, 28] },
    baguaApplicable: false,
  },
};