import type { RuleRanges, RuleWeights, TopCombination } from './types';
import { computePenalties } from './rule-filter';
import type { ScoreShape } from './shape';

interface BeamState {
  combo: number[];
  partialScore: number; // Σ ln(score)
}

/**
 * Beam search 生成排名靠前的组合。
 *
 * `scores` 按「分区索引」排列：index 0 对应号码 `numberOffset`。默认
 * `numberOffset = 1`（1..N 的常规号码池）；数字型彩种传 0 时 index 0 即号码 0。
 * `draws` 必须使用真实号码（不是索引），因为规则罚分按真实和值/跨度计算。
 *
 * `allowRepeats`（数字型彩种为 true）：组选玩法下同一注允许出现相同号码
 * （3D 的「1 1 2」是合法的组选3 型）。默认 false —— 非数字型彩种一注内
 * 号码必须互异。
 */
export function generateTopCombinations(
  scores: number[],
  pickCount: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  draws: number[][] = [],
  beamWidth: number = 100,
  numberOffset: number = 1,
  allowRepeats: boolean = false,
): TopCombination[] {
  const N = scores.length;
  if (N === 0 || pickCount === 0) return [];

  // Candidate pool: top (pickCount + 10) scores (capped at N)
  const poolSize = Math.min(N, pickCount + 10);
  const sortedIdx = scores
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s)
    .slice(0, poolSize)
    .map((x) => x.i + numberOffset);

  // Beam search
  let beam: BeamState[] = [{ combo: [], partialScore: 0 }];
  for (let slot = 0; slot < pickCount; slot++) {
    const next: BeamState[] = [];
    for (const state of beam) {
      for (const num of sortedIdx) {
        // 号码互异是默认约束；数字型彩种（组选）允许同号重复。
        if (!allowRepeats && state.combo.includes(num)) continue;
        const scoreVal = scores[num - numberOffset]!;
        const nextScore = state.partialScore + Math.log(Math.max(scoreVal, 1e-10));
        next.push({ combo: [...state.combo, num], partialScore: nextScore });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    // 同一组号码的不同排列会得到相同的组合分数，若直接截断 beam，
    // 有限的宽度会被排列重复占满，导致最终 topN 全是同一注组合。
    // 这里按「号码多重集」去重（排序后拼接），让 beam 宽度用于真正不同的组合。
    // 数字型彩种允许同号，多重集键也能把 [1,1,2] 与 [1,2,2] 区分开。
    const seen = new Set<string>();
    const uniqueBySet: BeamState[] = [];
    for (const state of next) {
      const key = [...state.combo].sort((a, b) => a - b).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      uniqueBySet.push(state);
      if (uniqueBySet.length >= beamWidth) break;
    }
    beam = uniqueBySet;
  }

  // Build TopCombinations with rule penalties
  const full: TopCombination[] = beam.map((s) => {
    const penalties = computePenalties(s.combo, draws, ruleRanges, ruleWeights);
    const totalPenalty = penalties.reduce((a, p) => a + p.weighted, 0);
    const sortedCombo = [...s.combo].sort((a, b) => a - b);
    // 组选口径下，一注的「形态」决定它覆盖多少种开奖排列：
    //   · 三个不同的号（组选6）→ 6 种排列
    //   · 两个相同的号（组选3）→ 3 种排列
    //   · 三个全相同（豹子）   → 1 种
    // 概率 = 排列数 × Π p_i，所以打分要乘上排列数 —— 否则均匀模型下
    // 引擎会系统性偏向「全相同」这种概率最低的形态。
    const shapeFactor = allowRepeats ? permutationCount(sortedCombo) : 1;
    const score = s.partialScore + Math.log(shapeFactor);
    return {
      combo: sortedCombo,
      partialScore: score,
      penalties,
      finalScore: score - totalPenalty,
    };
  });

  full.sort((a, b) => b.finalScore - a.finalScore);
  return full.slice(0, topN);
}

/**
 * 一个号码多重集对应的不同排列数（k! / Π m_i!）。
 *
 * 例：[1,2,3] → 6；[1,1,2] → 3；[1,1,1] → 1。
 */
export function permutationCount(combo: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const num of combo) counts.set(num, (counts.get(num) ?? 0) + 1);

  let result = factorial(combo.length);
  for (const count of counts.values()) result /= factorial(count);
  return result;
}

function factorial(n: number): number {
  let result = 1;
  for (let i = 2; i <= n; i += 1) result *= i;
  return result;
}

/**
 * 按位（直选）组合生成：每个位置独立取一个数字，按顺序拼成一注。
 *
 * 与袋模型的关键区别：
 *   · 候选池按**位置**取分，不同位置可以选同一个数字（3D 的 1 1 2 合法）；
 *   · 组合顺序就是位数顺序，不做排序去重（[1,2,3] 与 [3,2,1] 是不同注）；
 *   · 没有组选的「排列数形态系数」—— 直选命中要求排列一致，概率就是各位置概率之积。
 */
export function generatePositionalCombinations(
  scores: number[],
  shape: ScoreShape,
  pickPerPosition: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  draws: number[][] = [],
  beamWidth: number = 100,
  numberOffset: number = 1,
): TopCombination[] {
  const { positions, poolSize } = shape;
  if (positions < 2 || poolSize === 0 || topN <= 0) return [];

  const candidatesByPosition: number[][] = [];
  for (let position = 0; position < positions; position++) {
    const start = position * poolSize;
    const slice = scores.slice(start, start + poolSize);
    const poolSizeN = Math.min(poolSize, pickPerPosition + 4);
    const ranked = slice
      .map((score, index) => ({ score, index }))
      .sort((a, b) => b.score - a.score)
      .slice(0, poolSizeN)
      .map((entry) => entry.index + numberOffset);
    candidatesByPosition.push(ranked);
  }

  let beam: BeamState[] = [{ combo: [], partialScore: 0 }];
  for (let position = 0; position < positions; position++) {
    const next: BeamState[] = [];
    for (const state of beam) {
      for (const num of candidatesByPosition[position]!) {
        const scoreVal = scores[position * poolSize + (num - numberOffset)]!;
        next.push({
          combo: [...state.combo, num],
          partialScore: state.partialScore + Math.log(Math.max(scoreVal, 1e-10)),
        });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    beam = next.slice(0, beamWidth);
  }

  const full: TopCombination[] = beam.map((state) => {
    const penalties = computePenalties(state.combo, draws, ruleRanges, ruleWeights);
    const totalPenalty = penalties.reduce((a, p) => a + p.weighted, 0);
    return {
      combo: state.combo,
      ordered: true,
      partialScore: state.partialScore,
      penalties,
      finalScore: state.partialScore - totalPenalty,
    };
  });

  full.sort((a, b) => b.finalScore - a.finalScore);
  return full.slice(0, topN);
}

