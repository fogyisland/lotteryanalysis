import type { ScoringInput, ScoringProvider } from '../types';
import { GAME_META } from '../game-meta';

const ALPHA = 0.01; // Smoothing for transition matrix

// Build per-position transition matrix: for each position k, construct
//   T_k[i][j] = count(j follows i in position k) / count(i in position k) + smoothing
// Average across positions to get final N-dim score.

export class MarkovProvider implements ScoringProvider {
  readonly name = 'markov' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum, gameCode } = input;
    const N = maxNum;
    if (draws.length === 0) return new Array(N).fill(1 / N);

    const meta = GAME_META[gameCode];
    // 特别号分区与主号分区的位宽不同（ssq 主号 6 位、蓝球 1 位），
    // 调用方可以显式覆盖；缺省沿用主号位宽。
    const positions = input.positions ?? 1;
    const pickCount = input.positions && input.positions > 1
      ? input.positions
      : input.pickCount ?? meta.mainPick;

    // 快乐8 的号码是无序袋。直接统计相邻两期共现会把「上一期号码 i」的
    // 条件状态丢掉，最后退化成边际频率；改为逐个号码计算 P(j in next draw | i in latest draw)。
    if (gameCode === 'kl8') {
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
    const latest = new Set(draws[draws.length - 1]!.filter((number) => number >= 1 && number <= N));
    const conditionalCounts = new Float64Array(N * N);
    const conditioningCounts = new Float64Array(N);
    for (let drawIndex = 1; drawIndex < draws.length; drawIndex++) {
      const previous = new Set(draws[drawIndex - 1]!);
      const current = new Set(draws[drawIndex]!);
      for (const source of previous) {
        if (source < 1 || source > N) continue;
        conditioningCounts[source - 1]! += 1;
        for (const target of current) {
          if (target >= 1 && target <= N) conditionalCounts[(source - 1) * N + (target - 1)]! += 1;
        }
      }
    }

    const out = new Array(N).fill(0);
    for (const source of latest) {
      const sourceIndex = source - 1;
      const denominator = conditioningCounts[sourceIndex]! + ALPHA * N;
      for (let target = 0; target < N; target++) {
        out[target]! += (conditionalCounts[sourceIndex * N + target]! + ALPHA) / denominator;
      }
    }
    const divisor = latest.size || 1;
    for (let target = 0; target < N; target++) out[target]! /= divisor;

    const total = out.reduce((a, b) => a + b, 0);
    if (total === 0) return new Array(N).fill(1 / N);
    const pick = Math.max(1, pickCount);
    return out.map((s) => (s / total) * pick);
  }
}
