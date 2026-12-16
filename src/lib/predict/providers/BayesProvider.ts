import type { ScoringInput, ScoringProvider } from '../types';

const ALPHA = 1; // Laplace smoothing strength
const TAU = 50; // exponential decay time constant (in draws)

export class BayesProvider implements ScoringProvider {
  readonly name = 'bayes' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;
    if (draws.length === 0) {
      return new Array(N).fill(1 / N);
    }

    const positions = input.positions ?? 1;
    if (positions > 1) return this.scorePositional(draws, N, positions);

    // Prior with Laplace smoothing:
    // P(i) = (count(i) + α) / (total + α·N)
    const counts = new Array(N).fill(0);
    for (const draw of draws) {
      for (const num of draw) {
        if (num >= 1 && num <= N) counts[num - 1]++;
      }
    }
    const total = counts.reduce((a, b) => a + b, 0);
    const prior = counts.map((c) => (c + ALPHA) / (total + ALPHA * N));

    // Conditional likelihood with exponential time decay:
    // 约定 draws 从旧到新排列，最近一期（index length-1）权重最大：
    // P(Xₜ | i) ∝ count(i in draw t) · wₜ + ε, wₜ = e^(-(T-1-t)/τ)
    const eps = 1e-6;
    const horizon = draws.length - 1;
    const condPerI = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let likelihood = 0;
      for (let t = 0; t < draws.length; t++) {
        const draw = draws[t]!;
        const w = Math.exp(-(horizon - t) / TAU);
        // binary indicator: does number (i+1) appear in draw at time t?
        const appears = draw.includes(i + 1) ? 1 : 0;
        likelihood += (appears + eps) * w;
      }
      condPerI[i] = likelihood;
    }

    // Posterior: P(i | X) ∝ P(X | i) · P(i)
    const posterior = prior.map((p, i) => p * condPerI[i]);
    const sum = posterior.reduce((a, b) => a + b, 0);
    if (sum === 0) return new Array(N).fill(1 / N);
    // 换算成「这个号开出来的概率」口径：份额 × 一期号码个数。
    //
    // 为什么：posterior 是「抽中的那个号是 i」的分布（和为 1）；
    // 而我们要的是「i 出现在这一期的 k 个号里」的概率 ≈ k × 份额
    // （不放回抽样的一阶近似，也是「选 k 个号」的期望命中 = k × 份额 的来源）。
    // 不换算的话，后面算「选 10 个号期望命中几个」会小 k 倍（快乐8 差 20 倍）。
    const pick = Math.max(1, input.pickCount ?? 1);
    return posterior.map((p) => (p / sum) * pick);
  }

  /**
   * 按位贝叶斯：每个位置各自统计频次与时间衰减似然。
   *
   * 位置是不同的事件空间（3D 的第一位与第三位历史上分布可以不同），
   * 把三位混在一起统计会把这个差异抹平。
   */
  private scorePositional(draws: number[][], N: number, positions: number): number[] {
    const horizon = draws.length - 1;
    const out = new Array(positions * N).fill(0);
    const eps = 1e-6;

    for (let position = 0; position < positions; position++) {
      const counts = new Array(N).fill(0);
      const cond = new Array(N).fill(0);

      for (let t = 0; t < draws.length; t++) {
        const value = draws[t]![position];
        if (value === undefined || value < 1 || value > N) continue;
        counts[value - 1]! += 1;
        const weight = Math.exp(-(horizon - t) / TAU);
        cond[value - 1]! += weight;
      }

      const total = counts.reduce((a, b) => a + b, 0);
      let sliceSum = 0;
      const base = position * N;
      for (let i = 0; i < N; i++) {
        const prior = (counts[i]! + ALPHA) / (total + ALPHA * N);
        const posterior = prior * (cond[i]! + eps);
        out[base + i] = posterior;
        sliceSum += posterior;
      }

      if (sliceSum === 0) {
        for (let i = 0; i < N; i++) out[base + i] = 1 / N;
      } else {
        for (let i = 0; i < N; i++) out[base + i] = out[base + i]! / sliceSum;
      }
    }

    return out;
  }
}
