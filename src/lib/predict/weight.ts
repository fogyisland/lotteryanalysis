// Phase 2: weight assignment — manual pass-through and adaptive Brier-Score scoring.
// Manual: validates sum=1, non-negative, returns as-is.
// Adaptive: walks back K draws, computes Brier Score per provider, then softmax inverse mapping.

import type { GameCode } from '../../../app/lib/games';
import type { ManualWeights, ScoringInput, ScoringProvider } from './types';
import { BayesProvider } from './providers/BayesProvider';
import { MarkovProvider } from './providers/MarkovProvider';
import { IncrementalBayes, IncrementalMarkov } from './incremental';
import { brierScoreShaped, scoreShape } from './shape';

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

/**
 * 两路可回测分支的证据权重 + 深度学习分支的固定先验份额。
 *
 *   w_m ∝ exp(-γ·BS_m)（其中 m ∈ {bayes, markov}），两者合计 1 - dlPrior；
 *   DL 固定占 dlPrior（没有模型时传 0）。
 *
 * 为什么 DL 不参与回测：它的权重是在训练数据上学出来的，模型已经「见过」
 * 历史每一期 —— 拿它去回测过去，不管输入怎么截断都是前视偏差（in-sample）。
 * 与其还原一个虚假的「自适应」，不如给它一个中性的先验份额（三路等权时的 1/3），
 * 让另外两路无训练分支自己按样本外表现竞争。
 */
export function evidenceWeights(
  bs: { bayes: number; markov: number },
  gamma: number,
  dlPrior: number,
): ManualWeights {
  const prior = Math.max(0, Math.min(1, dlPrior));
  const remaining = 1 - prior;
  const minBs = Math.min(bs.bayes, bs.markov);
  const eb = Math.exp(-gamma * (bs.bayes - minBs));
  const em = Math.exp(-gamma * (bs.markov - minBs));
  const total = eb + em;
  if (!(total > 0) || !Number.isFinite(total)) {
    return { bayes: remaining / 2, markov: remaining / 2, dl: prior };
  }
  return {
    bayes: (remaining * eb) / total,
    markov: (remaining * em) / total,
    dl: prior,
  };
}

/**
 * 自适应权重。
 *
 * · 只有**不依赖训练权重**的分支（贝叶斯、马尔可夫）参与滚动回测：
 *   逐期只用第 t 期之前的历史打分，再与第 t 期真实号码比 Brier，没有前视。
 * · 深度学习分支**不参与回测**（模型权重见过历史，回测必然前视）：
 *   有模型时给固定先验份额 1/3，没有模型时 0；其余份额由贝叶斯与马尔可夫
 *   按回测 Brier 分配（见 evidenceWeights）。公平开奖下两路证据差异是噪声，
 *   结果自然接近等权 —— 这正是期望意义下的最优选择。
 * · 三路输出统一用「每号开出来的概率」口径（袋模型和 ≈ 一期开号数）。
 *   回测时 bayes/markov 也必须传 pickCount —— 早先这里漏传，袋模型三路的
 *   Brier 量级不可比，融合权重实际是被口径差异而非准确度决定的。
 */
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
  /** EWMA Brier 指数衰减半衰尺度（期数）；缺省 100（<= 0 或 Infinity 表示等权）。 */
  ewmaDecay: number = 100,
): Promise<ManualWeights> {
  if (gamma <= 0) throw new Error('adaptiveWeights: gamma must be > 0');
  if (K < 50) throw new Error('adaptiveWeights: K must be >= 50');

  const N = Math.min(K, draws.length - 1);
  const shape = scoreShape(maxNum, positions);
  const brierSums = { bayes: 0, markov: 0 };
  const useEwma = Number.isFinite(ewmaDecay) && ewmaDecay > 0;
  let weightSum = 0;

  if (providers.bayes instanceof BayesProvider && providers.markov instanceof MarkovProvider) {
    const incBayes = new IncrementalBayes(maxNum, positions, pickCount);
    const incMarkov = new IncrementalMarkov(gameCode as GameCode, maxNum, positions, pickCount);
    const evalStart = draws.length - N;
    for (let i = 0; i < evalStart; i++) {
      const draw = draws[i]!;
      incBayes.update(draw, 1);
      incMarkov.pushDraw(draw);
    }
    const bayesBuf = new Array<number>(shape.flatSize);
    const markovBuf = new Array<number>(shape.flatSize);
    for (let i = evalStart; i < draws.length; i++) {
      const actualDraw = draws[i]!;
      const age = draws.length - 1 - i;
      const w = useEwma ? Math.exp(-age / ewmaDecay) : 1;
      const bayesPred = incBayes.score(bayesBuf);
      const markovPred = incMarkov.score(markovBuf);
      brierSums.bayes += w * brierScore(bayesPred, actualDraw, shape.positions);
      brierSums.markov += w * brierScore(markovPred, actualDraw, shape.positions);
      weightSum += w;
      incBayes.update(actualDraw, 1);
      incMarkov.pushDraw(actualDraw);
    }
  } else {
    for (let t = 1; t <= N; t++) {
      const history = draws.slice(0, draws.length - t);
      const actualDraw = draws[draws.length - t]!;
      const w = useEwma ? Math.exp(-(t - 1) / ewmaDecay) : 1;
      const input: ScoringInput = {
        gameCode: gameCode as GameCode,
        draws: history,
        maxNum,
        positions,
        pickCount,
      };
      const [bayesPred, markovPred] = await Promise.all([
        providers.bayes.score(input),
        providers.markov.score(input),
      ]);
      brierSums.bayes += w * brierScore(bayesPred, actualDraw, shape.positions);
      brierSums.markov += w * brierScore(markovPred, actualDraw, shape.positions);
      weightSum += w;
    }
  }

  const denom = weightSum > 0 ? weightSum : N;
  const bsAvg = {
    bayes: brierSums.bayes / denom,
    markov: brierSums.markov / denom,
  };
  // DL 是否有可用模型：只在 score() 成功加载过模型时 trainingMeta() 才非空
  // （run-predict 在第 3 步已经并行调用过三路 score）。
  const hasDlModel = Boolean(providers.dl.trainingMeta?.());
  return evidenceWeights(bsAvg, gamma, hasDlModel ? 1 / 3 : 0);
}

/**
 * 两路模型的 Brier 自适应权重：w_m = exp(-γ·BS_m) / Σ_k exp(-γ·BS_k)。
 * 特别号分区没有深度学习分支，复用同一套回测思想。
 */
export function twoWayWeightsFromBrier(
  bs: { bayes: number; markov: number },
  gamma: number,
): { bayes: number; markov: number } {
  const minBs = Math.min(bs.bayes, bs.markov);
  const eb = Math.exp(-gamma * (bs.bayes - minBs));
  const em = Math.exp(-gamma * (bs.markov - minBs));
  const total = eb + em;
  if (!(total > 0) || !Number.isFinite(total)) {
    return { bayes: 0.5, markov: 0.5 };
  }
  return { bayes: eb / total, markov: em / total };
}

/**
 * 三路模型的 Brier 自适应权重（保留给老调用方 / 对比实验）。
 * 注意：新代码请用 evidenceWeights —— DL 的 Brier 不应来自样本内回测。
 */
export function threeWayWeightsFromBrier(
  bs: { bayes: number; markov: number; dl: number },
  gamma: number,
): { bayes: number; markov: number; dl: number } {
  const minBs = Math.min(bs.bayes, bs.markov, bs.dl);
  const eb = Math.exp(-gamma * (bs.bayes - minBs));
  const em = Math.exp(-gamma * (bs.markov - minBs));
  const ed = Math.exp(-gamma * (bs.dl - minBs));
  const total = eb + em + ed;
  if (!(total > 0) || !Number.isFinite(total)) {
    return { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 };
  }
  return { bayes: eb / total, markov: em / total, dl: ed / total };
}
