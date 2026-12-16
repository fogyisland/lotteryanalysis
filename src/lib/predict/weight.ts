// Phase 2: weight assignment — manual pass-through and adaptive Brier-Score scoring.
// Manual: validates sum=1, non-negative, returns as-is.
// Adaptive: walks back K draws, computes Brier Score per provider, then softmax inverse mapping.

import type { ManualWeights, ScoringProvider } from './types';
import { brierScoreShaped, normalizeLogits } from './shape';

export function manualWeights(cfg: ManualWeights): ManualWeights {
  const EPS = 1e-6;
  // Check non-negative
  for (const [k, v] of Object.entries(cfg)) {
    if (v < 0) throw new Error(`manualWeights: negative weight ${k}=${v}`);
  }
  const sum = cfg.bayes + cfg.markov + cfg.dl;
  if (Math.abs(sum - 1) > EPS) {
    throw new Error(`manualWeights: weights sum to ${sum}, expected 1`);
  }
  return cfg;
}

// Brier Score: BS_m = (1/K) Σ_t Σ_i (P_m,t(i) - y_t,i)²
// y_t,i ∈ {0,1}: did number i appear in draw at time t?
// positions > 1 时按位判定（每位只有一个数字命中）。
export function brierScore(
  predictions: number[],
  actualDraw: number[],
  positions: number = 1,
): number {
  if (positions > 1) {
    const poolSize = predictions.length / positions;
    return brierScoreShaped(predictions, actualDraw, {
      positions,
      poolSize,
      flatSize: positions * poolSize,
    });
  }

  const actualSet = new Set(actualDraw);
  let sum = 0;
  for (let i = 0; i < predictions.length; i++) {
    const y = actualSet.has(i + 1) ? 1 : 0;
    const diff = predictions[i]! - y;
    sum += diff * diff;
  }
  return sum / predictions.length;
}

// Adaptive weights: w_m = exp(-γ · BS_m) / Σ_k exp(-γ · BS_k)
export async function adaptiveWeights(
  providers: { bayes: ScoringProvider; markov: ScoringProvider; dl: ScoringProvider },
  gameCode: string,
  draws: number[][],
  maxNum: number,
  gamma: number,
  K: number,
  positions: number = 1,
  /** 一期开几个号（袋模型的概率量级）；缺省 1。 */
  pickCount: number = 1,
): Promise<ManualWeights> {
  if (gamma <= 0) throw new Error('adaptiveWeights: gamma must be > 0');
  if (K < 50) throw new Error('adaptiveWeights: K must be >= 50');

  const N = Math.min(K, draws.length - 1);
  const shape = { positions: positions > 1 ? positions : 1, poolSize: maxNum, flatSize: (positions > 1 ? positions : 1) * maxNum };

  // For each provider, compute predictions for t = 1..N
  // Bayesian and Markov are cheap; compute individually.
  // For DL, use the full-history prediction + time decay (single inference).
  const providerNames = ['bayes', 'markov', 'dl'] as const;
  const brierSums: Record<typeof providerNames[number], number> = { bayes: 0, markov: 0, dl: 0 };

  // DL: single inference on full history，先按统一温度标定成概率分布再算 Brier。
  // 模型输出是 logits，直接拿 logits 算 Brier 会得到无意义的负数误差。
  const dlFullRaw = await providers.dl.score({
    gameCode: gameCode as any, draws, maxNum, positions, pickCount,
  });
  const dlFullPred = normalizeLogits(dlFullRaw, shape, 1.0);

  for (let t = 1; t <= N; t++) {
    const history = draws.slice(0, draws.length - t);
    const actualDraw = draws[draws.length - t]!;

    const bayesPred = await providers.bayes.score({ gameCode: gameCode as any, draws: history, maxNum, positions });
    const markovPred = await providers.markov.score({ gameCode: gameCode as any, draws: history, maxNum, positions });

    // DL: apply time decay to full-history prediction
    const tau = 100;
    const decay = Math.exp(-t / tau);
    const dlPred = dlFullPred.map((s) => s * decay);

    brierSums.bayes += brierScore(bayesPred, actualDraw, shape.positions);
    brierSums.markov += brierScore(markovPred, actualDraw, shape.positions);
    brierSums.dl += brierScore(dlPred, actualDraw, shape.positions);
  }

  const bsAvg = {
    bayes: brierSums.bayes / N,
    markov: brierSums.markov / N,
    dl: brierSums.dl / N,
  };

  // Softmax inverse mapping
  const expVals = {
    bayes: Math.exp(-gamma * bsAvg.bayes),
    markov: Math.exp(-gamma * bsAvg.markov),
    dl: Math.exp(-gamma * bsAvg.dl),
  };
  const total = expVals.bayes + expVals.markov + expVals.dl;
  if (total === 0) return { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 };

  return {
    bayes: expVals.bayes / total,
    markov: expVals.markov / total,
    dl: expVals.dl / total,
  };
}

/**
 * 两路模型的 Brier 自适应权重：w_m = exp(-γ·BS_m) / Σ_k exp(-γ·BS_k)。
 * 特别号分区没有深度学习分支，复用同一套回测思想。
 */
export function twoWayWeightsFromBrier(
  bs: { bayes: number; markov: number },
  gamma: number,
): { bayes: number; markov: number } {
  const eb = Math.exp(-gamma * bs.bayes);
  const em = Math.exp(-gamma * bs.markov);
  const total = eb + em;
  if (!(total > 0) || !Number.isFinite(total)) {
    return { bayes: 0.5, markov: 0.5 };
  }
  return { bayes: eb / total, markov: em / total };
}

/**
 * 三路模型的 Brier 自适应权重（特别号区接入独立 DL 模型后用）。
 */
export function threeWayWeightsFromBrier(
  bs: { bayes: number; markov: number; dl: number },
  gamma: number,
): { bayes: number; markov: number; dl: number } {
  const eb = Math.exp(-gamma * bs.bayes);
  const em = Math.exp(-gamma * bs.markov);
  const ed = Math.exp(-gamma * bs.dl);
  const total = eb + em + ed;
  if (!(total > 0) || !Number.isFinite(total)) {
    return { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 };
  }
  return { bayes: eb / total, markov: em / total, dl: ed / total };
}
