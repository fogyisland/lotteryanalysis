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
    return posterior.map((p) => p / sum);
  }
}
