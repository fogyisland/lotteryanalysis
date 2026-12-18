// 回测奖惩机制：用「只用历史」的滚动回测给号码做加减分。
//
// 思路很直白，也很容易验证：
//   对最近 lookback 期逐期「只用它之前的数据」算出预测概率 p_t(i)，
//   与真实开奖 y_t(i) 做差，按指数衰减加权求和：
//       r_i = Σ_t w_t (y_t(i) - p_t(i)) / Σ_t w_t
//   · r_i > 0：这段历史里实际开出**多于**模型预测（模型低估了它）→ 奖励加分；
//   · r_i < 0：实际开出**少于**模型预测（模型高估了它）→ 惩罚扣分。
// 整个过程没有用到目标期及之后的任何数据（严格 walk-forward），
// 因此可以原样放进滚动回测（src/lib/predict/backtest.ts）里检验是否真的有用。

import type { GameCode } from '../../../app/lib/games';
import { IncrementalBayes } from './incremental';
import { isPositional, normalizeSlices, scoreShape, type ScoreShape } from './shape';
import type { RewardPenaltyConfig } from './types';

/**
 * 默认回测奖惩：**默认关闭**。
 *
 * 实测（双色球 3488 期 walk-forward）：红球 top-6 命中差 = 0.000，蓝球的微弱正差属于多重比较噪声。
 * 残差量级（≈ ±0.03）远大于各号码基线概率的差距（≈ ±0.01），它实际上把排序替换成
 * 「近期热号」，而热手效应在独立同分布的开奖里没有依据。
 * 需要时由用户显式开启，并以 rollingBacktest 的配对检验为准。
 */
export const DEFAULT_REWARD_PENALTY: RewardPenaltyConfig = {
  enabled: false,
  lookback: 50,
  decay: 50,
  reward: 0.5,
  penalty: 0.5,
};

export interface RewardPenaltyResidualInput {
  gameCode: GameCode;
  maxNum: number;
  positions: number;
  /** 一期开几个号（袋模型概率口径）。 */
  drawPickCount: number;
  lookback?: number;
  decay?: number;
  /** 每次基线预测最多回看多少期历史（性能上限，默认 1000）。 */
  historyLimit?: number;
}

/**
 * 计算每个号码（或分位槽位）的回测奖惩残差。
 *
 * 基线预测用贝叶斯频次分支（不依赖训练权重、没有前视，而且足够快）：
 * 它代表「不带奖惩时模型给出的概率」，残差就是它与真实开奖之间的历史偏差。
 */
export async function computeRewardPenaltyResiduals(
  draws: number[][],
  input: RewardPenaltyResidualInput,
): Promise<number[]> {
  const positions = input.positions > 1 ? input.positions : 1;
  const shape = scoreShape(input.maxNum, positions);
  const flatSize = shape.flatSize;
  const residuals = new Array<number>(flatSize).fill(0);
  const lookback = Math.max(0, Math.min(input.lookback ?? DEFAULT_REWARD_PENALTY.lookback, draws.length));
  const decay = Math.max(1, input.decay ?? DEFAULT_REWARD_PENALTY.decay);
  const historyLimit = Math.max(0, input.historyLimit ?? 1000);
  if (lookback < 2) return residuals;

  const bayes = new IncrementalBayes(input.maxNum, positions, input.drawPickCount);
  const lastIndex = draws.length - 1;
  const startJ = Math.max(1, draws.length - lookback);
  const initFrom = historyLimit > 0 ? Math.max(0, startJ - historyLimit) : 0;
  for (let i = initFrom; i < startJ; i++) {
    bayes.update(draws[i]!, 1);
  }

  const probs = new Array<number>(flatSize);
  let weightSum = 0;

  for (let j = startJ; j < draws.length; j++) {
    const windowStart = historyLimit > 0 ? Math.max(0, j - historyLimit) : 0;
    if (j > windowStart) {
      bayes.score(probs);
      const weight = Math.exp(-(lastIndex - j) / decay);
      weightSum += weight;
      const actual = draws[j]!;

      if (!isPositional(shape)) {
        const actualSet = new Set(actual);
        for (let i = 0; i < flatSize; i++) {
          const y = actualSet.has(i + 1) ? 1 : 0;
          const p = probs[i];
          if (typeof p === 'number' && Number.isFinite(p)) {
            residuals[i] = residuals[i]! + weight * (y - p);
          }
        }
      } else {
        for (let position = 0; position < shape.positions; position++) {
          const value = actual[position];
          const base = position * shape.poolSize;
          for (let i = 0; i < shape.poolSize; i++) {
            const y = value === i + 1 ? 1 : 0;
            const p = probs[base + i];
            if (typeof p === 'number' && Number.isFinite(p)) {
              residuals[base + i] = residuals[base + i]! + weight * (y - p);
            }
          }
        }
      }
    }

    bayes.update(draws[j]!, 1);
    if (historyLimit > 0) {
      const evictIdx = j - historyLimit;
      if (evictIdx >= initFrom) {
        bayes.update(draws[evictIdx]!, -1);
      }
    }
  }

  if (!(weightSum > 0)) return residuals;
  return residuals.map((value) => value / weightSum);
}

/**
 * 把回测奖惩残差应用到融合分数上。
 *
 * · 奖励：r_i > 0 的号码加 `reward * r_i`；
 * · 惩罚：r_i < 0 的号码减 `penalty * |r_i|`（结果不为负）；
 * · 袋模型保持概率量级（调整后按原总和缩放，期望命中基准不受影响）；
 *   按位模型逐位归一，保证每一位仍是一份类别分布。
 */
export function applyRewardPenalty(
  scores: readonly number[],
  residuals: readonly number[],
  config: RewardPenaltyConfig,
  shape: ScoreShape,
): number[] {
  const base = scores.slice();
  if (!config.enabled || base.length === 0) return base;
  const reward = Math.max(0, config.reward);
  const penalty = Math.max(0, config.penalty);
  if (reward === 0 && penalty === 0) return base;

  const sumBefore = base.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
  const adjusted = base.map((value, i) => {
    const raw = typeof value === 'number' && Number.isFinite(value) ? value : 0;
    const residual = residuals[i];
    if (typeof residual !== 'number' || !Number.isFinite(residual) || residual === 0) {
      return Math.max(1e-12, raw);
    }
    const adjustment = residual > 0 ? reward * residual : penalty * residual;
    return Math.max(1e-12, raw + adjustment);
  });

  if (isPositional(shape)) return normalizeSlices(adjusted, shape);

  const sumAfter = adjusted.reduce((sum, value) => sum + value, 0);
  if (!(sumAfter > 0) || !Number.isFinite(sumAfter)) return base;
  if (!(sumBefore > 0)) return adjusted;
  const scale = sumBefore / sumAfter;
  return adjusted.map((value) => value * scale);
}

/** 校验回测奖惩配置；合法返回 null，否则返回错误码。 */
export function validateRewardPenalty(
  config: RewardPenaltyConfig | undefined,
): 'invalid_params' | null {
  if (!config) return null;
  if (!Number.isInteger(config.lookback) || config.lookback < 2 || config.lookback > 1000) {
    return 'invalid_params';
  }
  if (!(typeof config.decay === 'number') || !Number.isFinite(config.decay) || config.decay <= 0) {
    return 'invalid_params';
  }
  if (
    typeof config.reward !== 'number' || !Number.isFinite(config.reward)
    || config.reward < 0 || config.reward > 1
  ) {
    return 'invalid_params';
  }
  if (
    typeof config.penalty !== 'number' || !Number.isFinite(config.penalty)
    || config.penalty < 0 || config.penalty > 1
  ) {
    return 'invalid_params';
  }
  return null;
}
