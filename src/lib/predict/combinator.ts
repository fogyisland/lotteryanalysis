import type { RuleRanges, RuleWeights, TopCombination } from './types';
import { computePenalties, identifyHotNumbers } from './rule-filter';
import { extractFeatures } from '../lottery/features';
import type { ScoreShape } from './shape';

export interface CombinatorOptions {
  /** 反大众热选度惩罚系数（乘以 popularity/100）；默认非数字型彩种 0.02，组选 0。 */
  popularityWeight?: number;
  /** MMR 组合分散度权重（抑制 topN 之间号码高度重合）；默认 0.35（0 = 关闭）。 */
  diversityWeight?: number;
}

interface BeamState {
  combo: number[];
  partialScore: number; // Σ ln(score)
  nextIdx?: number;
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
  options: CombinatorOptions = {},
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

  // Beam search：按 sortedIdx 递增索引枚举，天然保证每个组合/多重集只生成一次，
  // 无需生成全排列后再 sort().join(',') 去重，也不会让排列重复挤占 beamWidth。
  let beam: BeamState[] = [{ combo: [], partialScore: 0, nextIdx: 0 }];
  for (let slot = 0; slot < pickCount; slot++) {
    const next: BeamState[] = [];
    for (const state of beam) {
      const start = state.nextIdx ?? 0;
      for (let i = start; i < sortedIdx.length; i++) {
        const num = sortedIdx[i]!;
        const scoreVal = scores[num - numberOffset]!;
        const nextScore = state.partialScore + Math.log(Math.max(scoreVal, 1e-10));
        next.push({
          combo: [...state.combo, num],
          partialScore: nextScore,
          nextIdx: allowRepeats ? i : i + 1,
        });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    beam = next.slice(0, beamWidth);
  }

  // 预计算热号集合：避免对 beam 中每注组合重复扫描最近 30 期。
  const hotNumbers = ruleRanges?.hotColdRatio ? identifyHotNumbers(draws) : undefined;
  const mainMin = numberOffset;
  const mainMax = numberOffset + N - 1;
  const popularityWeight = options.popularityWeight ?? (allowRepeats ? 0 : 0.02);
  const diversityWeight = options.diversityWeight ?? 0.35;

  // Build TopCombinations with rule penalties & 反大众热选度惩罚
  const full: TopCombination[] = beam.map((s) => {
    const penalties = computePenalties(s.combo, draws, ruleRanges, ruleWeights, hotNumbers);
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
    const popularity = !allowRepeats && sortedCombo.length >= 2
      ? extractFeatures(sortedCombo, { mainMin, mainMax }).popularity
      : undefined;
    const popularityPenalty = popularity !== undefined ? popularityWeight * (popularity / 10) : 0;
    return {
      combo: sortedCombo,
      partialScore: score,
      penalties,
      finalScore: score - totalPenalty - popularityPenalty,
      ...(popularity !== undefined ? { popularity } : {}),
    };
  });

  full.sort((a, b) => b.finalScore - a.finalScore);
  return selectDiverseTopN(full, topN, diversityWeight);
}

/** 两个组合的 Jaccard 重合度（0..1）。 */
function comboJaccard(a: readonly number[], b: readonly number[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const x of setA) {
    if (setB.has(x)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * MMR（Maximal Marginal Relevance）组合分散度筛选：
 * 在保持第 1 注得分最高的前提下，抑制后续推荐注之间号码过度重合，
 * 再按 finalScore 降序返回。
 */
export function selectDiverseTopN(
  sortedCombos: readonly TopCombination[],
  topN: number,
  diversityWeight: number = 0.35,
): TopCombination[] {
  if (topN <= 0 || sortedCombos.length === 0) return [];
  if (diversityWeight <= 0 || sortedCombos.length <= 1 || topN === 1) {
    return sortedCombos.slice(0, topN);
  }

  const remaining = sortedCombos.slice();
  const selected: TopCombination[] = [remaining.shift()!];

  while (selected.length < topN && remaining.length > 0) {
    let bestIdx = 0;
    let bestMmr = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]!;
      let maxOverlap = 0;
      for (const picked of selected) {
        const j = comboJaccard(candidate.combo, picked.combo);
        if (j > maxOverlap) maxOverlap = j;
      }
      const mmr = candidate.finalScore - diversityWeight * maxOverlap;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }
    selected.push(remaining.splice(bestIdx, 1)[0]!);
  }

  return selected.sort((a, b) => b.finalScore - a.finalScore);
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

  const hotNumbers = ruleRanges?.hotColdRatio ? identifyHotNumbers(draws) : undefined;
  const full: TopCombination[] = beam.map((state) => {
    const penalties = computePenalties(state.combo, draws, ruleRanges, ruleWeights, hotNumbers);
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

