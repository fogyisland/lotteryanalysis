import type { ScoringInput, ScoringProvider } from '../types';
import { jamesSteinProbabilities } from '../james-stein';

/**
 * 贝叶斯分支：基于 James-Stein（Empirical Bayes）的多项分布全历史收缩估计
 * （Hausser & Strimmer 2009, JMLR）。
 *
 * 在 Brier（平方误差）损失下，相比固定拉普拉斯平滑（α=1），James-Stein 会按
 * 样本量与偏离均匀分布的方差比自动计算最优收缩强度 λ* ∈ [0, 1]：
 *   · 若历史频次偏离只是抽样噪声，λ* → 1，自动回到均匀基准；
 *   · 若存在真实的长期偏差，λ* 自动下降以保留信号。
 *
 * 输出口径（与其它分支统一）：**这个号开出来的概率**。
 *   · 袋模型：James-Stein 份额 × pickCount（一期开号数），全部加起来 = 开号数；
 *   · 按位模型：每个位置一份类别分布（各位独立归一）。
 */
export class BayesProvider implements ScoringProvider {
  readonly name = 'bayes' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;
    const positions = input.positions && input.positions > 1 ? input.positions : 1;
    const pick = Math.max(1, input.pickCount ?? 1);

    if (draws.length === 0) {
      if (positions > 1) return new Array(positions * N).fill(1 / N);
      return new Array(N).fill(pick / N);
    }

    if (positions > 1) return this.scorePositional(draws, N, positions);

    const counts = new Array<number>(N).fill(0);
    let total = 0;
    for (const draw of draws) {
      for (const num of draw) {
        if (num >= 1 && num <= N) {
          counts[num - 1] = counts[num - 1]! + 1;
          total += 1;
        }
      }
    }

    return jamesSteinProbabilities(counts, total, N, pick);
  }

  /** 按位贝叶斯：每个位置各自一份 James-Stein 收缩频次分布（各位置是不同事件空间）。 */
  private scorePositional(draws: number[][], N: number, positions: number): number[] {
    const out = new Array<number>(positions * N).fill(0);

    for (let position = 0; position < positions; position++) {
      const counts = new Array<number>(N).fill(0);
      let total = 0;
      for (const draw of draws) {
        const value = draw[position];
        if (value === undefined || value < 1 || value > N) continue;
        counts[value - 1] = counts[value - 1]! + 1;
        total += 1;
      }
      jamesSteinProbabilities(counts, total, N, 1, out, 0, position * N);
    }

    return out;
  }
}
