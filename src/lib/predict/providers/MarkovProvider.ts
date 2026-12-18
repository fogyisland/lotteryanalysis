import type { ScoringInput, ScoringProvider } from '../types';
import { GAME_META } from '../game-meta';

const ALPHA = 0.01; // Smoothing for positional transition matrix（按位模型）

/**
 * 袋模型（号码无序）的先验强度：相当于每行预先放入这么多「按基准概率分布」的伪样本。
 *
 * 双色球红球每个号码作为条件状态只出现约 600 次，蓝球每个转移格子平均只有约 13 次；
 * 原来 0.01 的平滑几乎等于直接记忆原始转移计数（实测 Brier 显著差于均匀分布）。
 * 强先验让「没有足够证据的转移」自然回到基准概率。
 */
export const BAG_PRIOR_STRENGTH = 50;

// Build per-position transition matrix: for each position k, construct
//   T_k[i][j] = count(j follows i in position k) / count(i in position k) + smoothing
// Average across positions to get final N-dim score.

export class MarkovProvider implements ScoringProvider {
  readonly name = 'markov' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum, gameCode } = input;
    const N = maxNum;
    const positions = input.positions ?? 1;
    if (draws.length === 0) {
      if (positions > 1) return new Array(positions * N).fill(1 / N);
      return new Array(N).fill(Math.max(1, input.pickCount ?? 1) / N);
    }

    const meta = GAME_META[gameCode];
    // 特别号分区与主号分区的位宽不同（ssq 主号 6 位、蓝球 1 位），
    // 调用方可以显式覆盖；缺省沿用主号位宽。
    const pickCount = input.positions && input.positions > 1
      ? input.positions
      : input.pickCount ?? meta.mainPick;

    // 袋模型（快乐8 / 双色球红球 / 大乐透前后区 / 七乐彩 / 蓝球）的号码是无序集合。
    // 升序存储下「第 k 个位置」只是顺序统计量，把它当成独立马尔可夫链没有意义，
    // 且每格样本极少 → 过拟合。统一改为号码级条件：
    //   P(j in next draw | i in latest draw)，并配强先验。
    if (positions <= 1) {
      return this.scoreCoOccurrence(draws, N, pickCount);
    }

    // Position-based: for each position k (0..pickCount-1), build N×N transition matrix
    const positionScores: number[][] = Array.from({ length: pickCount }, () => new Array(N).fill(0));

    for (let k = 0; k < pickCount; k++) {
      const trans = Array.from({ length: N }, () => new Array(N).fill(0));
      const rowCounts = new Array(N).fill(0);

      for (let t = 1; t < draws.length; t++) {
        const prev = draws[t - 1]![k]!;
        const curr = draws[t]![k]!;
        if (prev >= 1 && prev <= N && curr >= 1 && curr <= N) {
          trans[prev - 1]![curr - 1]!++;
          rowCounts[prev - 1]!++;
        }
      }

      // Use last draw's number at position k as state
      const lastDraw = draws[draws.length - 1]!;
      const last = lastDraw[k];
      if (last === undefined || last < 1 || last > N) {
        // No state available, contribute uniform
        for (let i = 0; i < N; i++) positionScores[k]![i] = 1 / N;
        continue;
      }

      const stateRow = trans[last - 1]!;
      const rowCount = rowCounts[last - 1]!;
      for (let j = 0; j < N; j++) {
        positionScores[k]![j] = (stateRow[j]! + ALPHA) / (rowCount + ALPHA * N);
      }
    }

    // 按位模型：每个位置是独立的状态机，直接返回分位分布。
    // 袋模型（红球区）才需要把各位置平均成一份整体热度。
    if (positions > 1) {
      const flat = new Array(positions * N);
      for (let k = 0; k < positions; k++) {
        for (let i = 0; i < N; i++) {
          flat[k * N + i] = positionScores[k]![i]!;
        }
      }
      return flat;
    }

    // Average across positions
    const out = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let k = 0; k < pickCount; k++) sum += positionScores[k]![i]!;
      out[i] = sum / pickCount;
    }

    // 换算成「这个号开出来的概率」口径（份额 × 一期号码个数），同贝叶斯分支：
    // 份额分布的「和为 1」是「抽中的那个号是谁」，而我们要的是
    // 「这个号会不会出现在这一期的 k 个号里」≈ k × 份额。
    const total = out.reduce((a, b) => a + b, 0);
    if (total === 0) return new Array(N).fill(1 / N);
    const pick = Math.max(1, pickCount);
    return out.map((s) => (s / total) * pick);
  }

  // For kl8: P(j appears next draw | i just appeared) = co-occurrence estimate
  private scoreCoOccurrence(draws: number[][], N: number, pickCount: number): number[] {
    const pick = Math.max(1, pickCount);
    const latest = new Set(draws[draws.length - 1]!.filter((number) => number >= 1 && number <= N));
    const conditionalCounts = new Float64Array(N * N);
    const conditioningCounts = new Float64Array(N);
    const prevStamp = new Int32Array(N);
    const currStamp = new Int32Array(N);
    const prevNums: number[] = [];
    const currNums: number[] = [];

    for (let drawIndex = 1; drawIndex < draws.length; drawIndex++) {
      prevNums.length = 0;
      currNums.length = 0;
      for (const source of draws[drawIndex - 1]!) {
        if (source >= 1 && source <= N && prevStamp[source - 1] !== drawIndex) {
          prevStamp[source - 1] = drawIndex;
          prevNums.push(source - 1);
        }
      }
      for (const target of draws[drawIndex]!) {
        if (target >= 1 && target <= N && currStamp[target - 1] !== drawIndex) {
          currStamp[target - 1] = drawIndex;
          currNums.push(target - 1);
        }
      }
      for (const sIdx of prevNums) {
        conditioningCounts[sIdx]! += 1;
        const rowOffset = sIdx * N;
        for (const tIdx of currNums) {
          conditionalCounts[rowOffset + tIdx]! += 1;
        }
      }
    }

    const out = new Array(N).fill(0);
    // 平滑先验按一期开号数缩放（ALPHA * pick / (ALPHA * N) = pick / N），
    // 确保「从未出现过的号码」与「高频出现的号码」对条件概率之和的贡献同为 pick。
    // 先验总强度 S：分母加 S，每个目标加 S·pick/N（保证先验和为 pick）。
    const smoothingTotal = BAG_PRIOR_STRENGTH;
    const smoothingPrior = (BAG_PRIOR_STRENGTH * pick) / N;
    for (const source of latest) {
      const sourceIndex = source - 1;
      const denominator = conditioningCounts[sourceIndex]! + smoothingTotal;
      const rowOffset = sourceIndex * N;
      for (let target = 0; target < N; target++) {
        out[target]! += (conditionalCounts[rowOffset + target]! + smoothingPrior) / denominator;
      }
    }
    const divisor = latest.size || 1;
    for (let target = 0; target < N; target++) out[target]! /= divisor;

    const total = out.reduce((a, b) => a + b, 0);
    if (total === 0) return new Array(N).fill(pick / N);
    return out.map((s) => (s / total) * pick);
  }
}
