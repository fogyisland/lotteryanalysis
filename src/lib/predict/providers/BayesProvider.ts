import type { ScoringInput, ScoringProvider } from '../types';

// 拉普拉斯平滑强度（等价于 Dirichlet 先验 α=1）。
const ALPHA = 1;

/**
 * 贝叶斯分支：Dirichlet-Multinomial 平滑的**全历史频次**估计。
 *
 * 早先这里还把指数时间衰减似然（τ=50）乘进 posterior：在公平开奖下
 * 「最近 50 期更热」只是噪声，而且 τ=50 时每个号平均只由约 9 次出现决定
 * （双色球相对误差 ~33%）—— 把长期频次好不容易攒出来的精度稀释掉，
 * 排序完全交给随机波动。现在只保留带平滑的长期频率：
 * 如果长期频次真的偏离基频，那一偏离才是证据；否则它自然接近均匀。
 *
 * 输出口径（与其它分支统一）：**这个号开出来的概率**。
 *   · 袋模型：平滑份额 × pickCount（一期开号数），全部加起来 ≈ 开号数；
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

    // 份额 = (count + α) / (total + α·N)，再换算成「这个号开出来的概率」。
    return counts.map((count) => ((count + ALPHA) / (total + ALPHA * N)) * pick);
  }

  /** 按位贝叶斯：每个位置各自一份平滑频次分布（各位置是不同事件空间）。 */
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
      const base = position * N;
      for (let i = 0; i < N; i++) {
        out[base + i] = (counts[i]! + ALPHA) / (total + ALPHA * N);
      }
    }

    return out;
  }
}
