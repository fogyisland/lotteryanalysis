// 滚动回测：只用「当期之前」的历史逐期预测，再用真实开奖打分。
//
// 这是对所有可回测组件的统一体检台：
//   · 基线 = 贝叶斯 + 马尔可夫等权融合（不依赖训练权重，天然可 walk-forward）；
//   · 对照 = 同一融合再叠加**回测奖惩**（reward-penalty.ts 的残差校正）。
// 每一期都严格只用 j 之前的 draws 算预测，再用 draws[j] 算 Brier / 期望命中 /
// 实际命中 —— 不碰未来数据，所以结果可以拿来判断奖惩机制到底有没有用、
// 以及调整强度会不会过头。

import type { GameCode } from '../../../app/lib/games';
import { IncrementalBayes, IncrementalMarkov } from './incremental';
import { MarkovProvider } from './providers/MarkovProvider';
import {
  applyRewardPenalty,
  computeRewardPenaltyResiduals,
  DEFAULT_REWARD_PENALTY,
} from './reward-penalty';
import {
  brierScoreShaped,
  isPositional,
  scoreShape,
  type ScoreShape,
} from './shape';
import type { RewardPenaltyConfig } from './types';

export interface BacktestOptions {
  gameCode: GameCode;
  /** 历史开奖（旧 → 新，已映射到 1..N 索引空间）。 */
  draws: number[][];
  maxNum: number;
  /** 按位位数；缺省 / 1 = 袋模型。 */
  positions?: number;
  /** 一期开几个号（袋模型概率口径；按位模型可省略）。 */
  drawPickCount: number;
  /** 一注几个号（玩法口径）；缺省 = drawPickCount。 */
  betPick?: number;
  /** 从最近多少期里滚动评估（每期都只用它之前的历史）。 */
  lookback?: number;
  /** 历史长度上限（默认 1000 期）。 */
  historyLimit?: number;
  /** 两路 provider 的融合权重；缺省等权。 */
  providerWeights?: { bayes: number; markov: number };
  /** 回测奖惩配置；缺省 DEFAULT_REWARD_PENALTY。 */
  rewardPenalty?: RewardPenaltyConfig;
}

export interface BacktestMetrics {
  brier: number;
  expectedHits: number;
  actualHits: number;
}

/** 成对差值统计（d_i = 对照_i − 基线_i）。 */
export interface PairedDiff {
  mean: number;
  se: number;
  z: number;
  n: number;
}

export interface RollingBacktestSummary {
  periods: number;
  base: BacktestMetrics;
  adjusted: BacktestMetrics;
  /** adjusted − base：Brier 负值 = 更好；期望命中 / 实际命中正值 = 更好。 */
  diff: {
    brier: PairedDiff | null;
    expectedHits: PairedDiff | null;
    actualHits: PairedDiff | null;
  };
  rewardPenalty: RewardPenaltyConfig;
}

interface PeriodScore {
  brier: number;
  expectedHits: number;
  actualHits: number;
}

function pickTopBag(probs: readonly number[], actual: readonly number[], betPick: number): {
  expectedHits: number;
  actualHits: number;
} {
  const actualSet = new Set(actual);
  const order = probs
    .map((score, index) => ({ score, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, Math.max(1, betPick));
  let expectedHits = 0;
  let actualHits = 0;
  for (const item of order) {
    expectedHits += Number.isFinite(item.score) ? item.score : 0;
    if (actualSet.has(item.index + 1)) actualHits += 1;
  }
  return { expectedHits, actualHits };
}

function pickTopPositional(probs: readonly number[], actual: readonly number[], shape: ScoreShape): {
  expectedHits: number;
  actualHits: number;
} {
  let expectedHits = 0;
  let actualHits = 0;
  for (let position = 0; position < shape.positions; position++) {
    const base = position * shape.poolSize;
    let bestIndex = 0;
    let bestProb = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < shape.poolSize; i++) {
      const value = probs[base + i];
      if (typeof value === 'number' && Number.isFinite(value) && value > bestProb) {
        bestProb = value;
        bestIndex = i;
      }
    }
    expectedHits += Number.isFinite(bestProb) ? Math.max(0, bestProb) : 0;
    if (actual[position] === bestIndex + 1) actualHits += 1;
  }
  return { expectedHits, actualHits };
}

function scorePeriod(
  probs: readonly number[],
  actual: readonly number[],
  shape: ScoreShape,
  betPick: number,
): PeriodScore {
  const brier = brierScoreShaped(probs as number[], actual as number[], shape);
  const hits = isPositional(shape)
    ? pickTopPositional(probs, actual, shape)
    : pickTopBag(probs, actual, betPick);
  return { brier, expectedHits: hits.expectedHits, actualHits: hits.actualHits };
}

/** 成对差值（d_i = candidate_i − baseline_i）的均值与 z 统计量。 */
export function pairedDiff(
  candidate: readonly number[],
  baseline: readonly number[],
): PairedDiff | null {
  const n = Math.min(candidate.length, baseline.length);
  if (n < 2) return null;
  const diffs: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = candidate[i];
    const b = baseline[i];
    if (
      typeof a !== 'number' || typeof b !== 'number'
      || !Number.isFinite(a) || !Number.isFinite(b)
    ) {
      return null;
    }
    diffs.push(a - b);
  }
  const mean = diffs.reduce((sum, value) => sum + value, 0) / n;
  const variance = diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const se = Math.sqrt(variance / n);
  const z = se > 0
    ? mean / se
    : mean === 0
      ? 0
      : Math.sign(mean) * Number.POSITIVE_INFINITY;
  return { mean, se, z, n };
}

function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * 滚动 walk-forward 回测：对比「基线融合」与「基线 + 回测奖惩」。
 *
 * 每一期 j 只用 draws[0..j-1]，因此奖惩残差与基线预测都不含前视偏差。
 */
export async function rollingBacktest(options: BacktestOptions): Promise<RollingBacktestSummary> {
  if (!Number.isInteger(options.maxNum) || options.maxNum < 2) {
    throw new Error('rollingBacktest: maxNum 必须 >= 2');
  }
  const positions = options.positions && options.positions > 1 ? options.positions : 1;
  const shape = scoreShape(options.maxNum, positions);
  const drawPickCount = options.drawPickCount > 0 ? options.drawPickCount : 1;
  const betPick = options.betPick && options.betPick > 0 ? options.betPick : drawPickCount;
  const historyLimit = options.historyLimit && options.historyLimit > 1 ? options.historyLimit : 1000;
  const learnWeight = options.providerWeights ?? { bayes: 0.5, markov: 0.5 };
  const wbRaw = Math.max(0, learnWeight.bayes);
  const wmRaw = Math.max(0, learnWeight.markov);
  const wTotal = wbRaw + wmRaw;
  const wb = wTotal > 0 ? wbRaw / wTotal : 0.5;
  const wm = wTotal > 0 ? wmRaw / wTotal : 0.5;
  // 回测的目的就是比较「有/无奖惩」，所以默认开启（即使产品默认关闭奖惩）。
  const config: RewardPenaltyConfig = { ...DEFAULT_REWARD_PENALTY, enabled: true, ...(options.rewardPenalty ?? {}) };

  const draws = options.draws;
  const requested = options.lookback && options.lookback > 0 ? options.lookback : 100;
  // 至少要留一期历史给第一期做预测。
  const periods = Math.min(Math.floor(requested), Math.max(0, draws.length - 1));
  if (periods < 1) {
    throw new Error('rollingBacktest: 历史期数不足（至少需要 2 期）');
  }

  const markov = new MarkovProvider();
  const incBayes = new IncrementalBayes(options.maxNum, positions, drawPickCount);
  const incMarkov = new IncrementalMarkov(options.gameCode, options.maxNum, positions, drawPickCount);
  const startJ = draws.length - periods;
  const initFrom = Math.max(0, startJ - historyLimit);
  for (let i = initFrom; i < startJ; i++) {
    incBayes.update(draws[i]!, 1);
  }
  const canUseIncMarkov = draws.length <= historyLimit;
  if (canUseIncMarkov) {
    for (let i = 0; i < startJ; i++) {
      incMarkov.pushDraw(draws[i]!);
    }
  }

  const bayesBuf = new Array<number>(shape.flatSize);
  const markovBuf = new Array<number>(shape.flatSize);
  const baseScores: PeriodScore[] = [];
  const adjustedScores: PeriodScore[] = [];

  for (let j = startJ; j < draws.length; j++) {
    const windowStart = Math.max(0, j - historyLimit);
    const history = draws.slice(windowStart, j);
    if (history.length > 0) {
      const bayesProbs = incBayes.score(bayesBuf);
      const markovProbs = canUseIncMarkov
        ? incMarkov.score(markovBuf)
        : await markov.score({
          gameCode: options.gameCode,
          draws: history,
          maxNum: options.maxNum,
          positions,
          pickCount: drawPickCount,
        });
      const baseProbs = bayesProbs.map((p, i) => wb * p + wm * (markovProbs[i] ?? p));
      const actual = draws[j]!;

      let adjustedProbs = baseProbs;
      if (config.enabled && (config.reward > 0 || config.penalty > 0)) {
        const residuals = await computeRewardPenaltyResiduals(history, {
          gameCode: options.gameCode,
          maxNum: options.maxNum,
          positions,
          drawPickCount,
          lookback: config.lookback,
          decay: config.decay,
          historyLimit,
        });
        adjustedProbs = applyRewardPenalty(baseProbs, residuals, config, shape);
      }

      baseScores.push(scorePeriod(baseProbs, actual, shape, betPick));
      adjustedScores.push(scorePeriod(adjustedProbs, actual, shape, betPick));
    }

    incBayes.update(draws[j]!, 1);
    const evictIdx = j - historyLimit;
    if (evictIdx >= initFrom) {
      incBayes.update(draws[evictIdx]!, -1);
    }
    if (canUseIncMarkov) {
      incMarkov.pushDraw(draws[j]!);
    }
  }

  if (baseScores.length === 0) {
    throw new Error('rollingBacktest: 没有可评估的期次');
  }

  const summarize = (scores: PeriodScore[]): BacktestMetrics => ({
    brier: average(scores.map((item) => item.brier)),
    expectedHits: average(scores.map((item) => item.expectedHits)),
    actualHits: average(scores.map((item) => item.actualHits)),
  });

  return {
    periods: baseScores.length,
    base: summarize(baseScores),
    adjusted: summarize(adjustedScores),
    diff: {
      brier: pairedDiff(
        adjustedScores.map((item) => item.brier),
        baseScores.map((item) => item.brier),
      ),
      expectedHits: pairedDiff(
        adjustedScores.map((item) => item.expectedHits),
        baseScores.map((item) => item.expectedHits),
      ),
      actualHits: pairedDiff(
        adjustedScores.map((item) => item.actualHits),
        baseScores.map((item) => item.actualHits),
      ),
    },
    rewardPenalty: config,
  };
}
