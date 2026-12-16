import { l1Normalize } from './normalize';

export interface FuseOptions {
  /**
   * 保留各路的**概率量级**，不做全局 L1 归一。
   *
   * 袋模型（双色球 / 大乐透 / 七乐彩 / 快乐8）必须开：各路输出的是
   * 「这个号开出来的概率」（和 ≈ 一期号码个数，如快乐8 ≈ 20），
   * 归一到 1 之后
   *   · 「选 10 个号的期望命中」= Σp 会小 20 倍；
   *   · Brier 比的是「和为 1 的分布」与「20 个 1 的 multi-hot」，完全失真。
   *
   * 按位模型（3D / 排列3 / 排列5 / 七星彩）保持关闭：那里的分布是
   * 「每位一个类别分布」，后面由 normalizeSlices 逐位归一。
   */
  preserveScale?: boolean;
  /**
   * 平滑项的基准值（每个号码的「无信息」概率）= 一期号码个数 / 号码池大小。
   * 缺省 1/N。
   */
  baseRate?: number;
}

export function fuse(
  probs: { bayes: number[]; markov: number[]; dl: number[] },
  weights: { bayes: number; markov: number; dl: number },
  lambdaSmooth: number,
  options: FuseOptions = {},
): number[] {
  const N = probs.bayes.length;
  if (N === 0) throw new Error('fuse: empty probability vectors');
  if (probs.bayes.length !== probs.markov.length || probs.markov.length !== probs.dl.length) {
    throw new Error('fuse: probability vectors must have same length');
  }

  // S_ensemble(i) = Σ_m w_m · P_m(i)
  const ensemble = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    ensemble[i] = weights.bayes * probs.bayes[i]! + weights.markov * probs.markov[i]! + weights.dl * probs.dl[i]!;
  }

  // S_final(i) = (1-λ) · S_ensemble(i) + λ · baseRate
  // baseRate = 一期号码个数 / 号码池大小（无信息时的每号概率，如快乐8 20/80 = 0.25）
  const uniform = options.baseRate ?? 1 / N;
  const lambda = Math.max(0, Math.min(1, lambdaSmooth));
  const final = ensemble.map((s) => (1 - lambda) * s + lambda * uniform);

  // 保留量级时不做全局 L1：袋模型的分数就是概率，和 ≈ 一期号码个数。
  if (options.preserveScale) {
    const sum = final.reduce((a, b) => a + b, 0);
    if (sum <= 0) return new Array(N).fill(uniform);
    return final;
  }
  return l1Normalize(final);
}