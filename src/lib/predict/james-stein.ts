// James-Stein 多项分布收缩估计（Empirical Bayes）。
//
// 文献依据：Hausser & Strimmer (2009), "Entropy Inference and the James-Stein Estimator,
// with Application to Nonlinear Gene Association Networks", JMLR 10:1469-1484.
//
// 理论性质：在平方误差损失（即 Brier 分数）下，当类别数 N >= 3 时，
// 样本频率 MLE p_hat = c_k / n 是非容许（inadmissible）的。
// 向均匀目标 t_k = 1/N 收缩的解析最优强度为：
//   lambda* = min(1, (1 - sum_k p_hat_k^2) / ((n - 1) * sum_k (p_hat_k - 1/N)^2))
// · 当观测计数接近均匀分布（抽样噪声）时，分母约为 (N-1)/(nN)，lambda* 自动趋近 1；
// · 当历史确实存在系统性偏差时，lambda* 自动下降，保留真实信号。

/**
 * 计算多项分布 James-Stein 收缩强度 lambda* ∈ [0, 1]。
 */
export function jamesSteinLambda(
  counts: ArrayLike<number>,
  total: number,
  poolSize: number,
  offset: number = 0,
): number {
  if (poolSize <= 1 || total <= 1) return 1;
  const target = 1 / poolSize;
  let sumP2 = 0;
  let sumDiff2 = 0;
  for (let i = 0; i < poolSize; i++) {
    const p = counts[offset + i]! / total;
    sumP2 += p * p;
    const diff = p - target;
    sumDiff2 += diff * diff;
  }
  const denom = (total - 1) * sumDiff2;
  if (!(denom > 0) || !Number.isFinite(denom)) return 1;
  const raw = (1 - sumP2) / denom;
  if (!Number.isFinite(raw)) return 1;
  return Math.max(0, Math.min(1, raw));
}

/**
 * 对一组计数应用 James-Stein 收缩，输出和为 `scale` 的概率向量。
 * 份额先由 lambda* 向 1/N 收缩，再乘以 scale（按位模型传 1，袋模型传 pickCount）。
 */
export function jamesSteinProbabilities(
  counts: ArrayLike<number>,
  total: number,
  poolSize: number,
  scale: number = 1,
  out?: number[],
  srcOffset: number = 0,
  dstOffset: number = 0,
): number[] {
  const result = out ?? new Array<number>(dstOffset + poolSize);
  const target = 1 / poolSize;
  if (total <= 0) {
    const val = target * scale;
    for (let i = 0; i < poolSize; i++) result[dstOffset + i] = val;
    return result;
  }
  const lambda = jamesSteinLambda(counts, total, poolSize, srcOffset);
  const keep = 1 - lambda;
  const base = lambda * target;
  for (let i = 0; i < poolSize; i++) {
    const pHat = counts[srcOffset + i]! / total;
    result[dstOffset + i] = (base + keep * pHat) * scale;
  }
  return result;
}
