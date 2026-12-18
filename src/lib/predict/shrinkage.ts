// 按回测证据确定「向均匀基准收缩」的强度。
//
// 动机：公平开奖下，历史频次 / 转移计数偏离基准的部分几乎全是抽样噪声。
// 实测双色球 3488 期 walk-forward：频次、马尔可夫模型的 Brier 都显著**差于**
// 「所有号码一样」的均匀分布（红球 z≈+3 ~ +20，蓝球 z≈+4 ~ +14）。
// 固定的 5% 平滑远远不够，展示出来的概率与「期望命中」会系统性偏高。
//
// 做法（经验贝叶斯 / 校准回归）：
//   对最近 K 期做严格 walk-forward，得到每期的集成预测 e_t 与真实结果 y_t。
//   令 u 为均匀基准、d = e - u、r = y - u。收缩后预测 u + (1-λ)·d，
//   最小化 Σ‖r − (1-λ)d‖²，闭式解  (1-λ)* = Σ d·r / Σ d·d。
//   若模型没有任何校准信号，(1-λ)* ≤ 0 → λ 取上限 MAX_LAMBDA。
//
// λ 上限小于 1：保留号码之间的排序（λ = 1 会让所有分数相等，
// 组合生成器退化成「01 02 03…」）。排序不受 λ 影响，λ 只决定概率的量级。

import type { GameCode } from '../../../app/lib/games';
import { IncrementalBayes, IncrementalMarkov } from './incremental';
import { scoreShape } from './shape';

export const MAX_LAMBDA = 0.95;
const DEFAULT_PERIODS = 500;
const MIN_PERIODS = 30;

export interface ShrinkageInput {
  gameCode: GameCode;
  maxNum: number;
  positions: number;
  /** 一期开几个号（袋模型的概率口径）。 */
  drawPickCount: number;
  /** 回看期数上限。 */
  periods?: number;
}

export interface ShrinkageResult {
  /** 建议的收缩系数 λ ∈ [0, MAX_LAMBDA]。 */
  lambda: number;
  /** 实际用于估计的期数；不足时 = 0 且 lambda = MAX_LAMBDA 以外的保守值（见实现）。 */
  periods: number;
  /** 校准斜率 (1-λ)* 的原始估计（未截断），便于排查。 */
  slope: number | null;
}

/** 由原始斜率换算 λ（纯函数，便于单测）。 */
export function lambdaFromSlope(slope: number): number {
  if (!Number.isFinite(slope)) return MAX_LAMBDA;
  const keep = Math.max(1 - MAX_LAMBDA, Math.min(1, slope));
  return 1 - keep;
}

/**
 * 在 draws（旧 → 新，1..N 索引空间）上估计收缩系数。
 * 贝叶斯 + 马尔可夫等权作为被校准的集成（二者都不依赖训练权重，没有前视）。
 */
export function calibrateShrinkage(
  draws: number[][],
  input: ShrinkageInput,
): ShrinkageResult {
  const positions = input.positions > 1 ? input.positions : 1;
  const shape = scoreShape(input.maxNum, positions);
  const periods = Math.min(input.periods ?? DEFAULT_PERIODS, draws.length - 1);
  // 样本太少无法估计：保守地给最大收缩（宁可展示接近均匀的概率）。
  if (periods < MIN_PERIODS) return { lambda: MAX_LAMBDA, periods: 0, slope: null };

  const N = input.maxNum;
  const pick = Math.max(1, input.drawPickCount);
  const uniform = positions > 1 ? 1 / N : pick / N;

  const bayes = new IncrementalBayes(N, positions, pick);
  const markov = new IncrementalMarkov(input.gameCode, N, positions, pick);
  const evalStart = draws.length - periods;
  for (let i = 0; i < evalStart; i++) {
    bayes.update(draws[i]!, 1);
    markov.pushDraw(draws[i]!);
  }

  const bayesBuf = new Array<number>(shape.flatSize);
  const markovBuf = new Array<number>(shape.flatSize);
  const y = new Float64Array(shape.flatSize);
  let dd = 0;
  let dr = 0;

  for (let t = evalStart; t < draws.length; t++) {
    const actual = draws[t]!;
    const b = bayes.score(bayesBuf);
    const m = markov.score(markovBuf);
    y.fill(0);
    if (positions > 1) {
      for (let p = 0; p < positions; p++) {
        const value = actual[p];
        if (value !== undefined && value >= 1 && value <= N) y[p * N + value - 1] = 1;
      }
    } else {
      for (const value of actual) {
        if (value >= 1 && value <= N) y[value - 1] = 1;
      }
    }
    for (let i = 0; i < shape.flatSize; i++) {
      const e = 0.5 * b[i]! + 0.5 * m[i]!;
      if (!Number.isFinite(e)) continue;
      const d = e - uniform;
      dd += d * d;
      dr += d * (y[i]! - uniform);
    }
    bayes.update(actual, 1);
    markov.pushDraw(actual);
  }

  if (!(dd > 0)) return { lambda: MAX_LAMBDA, periods, slope: null };
  const slope = dr / dd;
  return { lambda: lambdaFromSlope(slope), periods, slope };
}
