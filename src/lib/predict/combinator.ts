import type { RuleRanges, RuleWeights, TopCombination } from './types';
import { computePenalties } from './rule-filter';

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
 */
export function generateTopCombinations(
  scores: number[],
  pickCount: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  draws: number[][] = [],
  beamWidth: number = 100,
  numberOffset: number = 1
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
        if (state.combo.includes(num)) continue;
        const scoreVal = scores[num - numberOffset]!;
        const nextScore = state.partialScore + Math.log(Math.max(scoreVal, 1e-10));
        next.push({ combo: [...state.combo, num], partialScore: nextScore });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    // 同一组号码的不同排列会得到相同的组合分数，若直接截断 beam，
    // 有限的宽度会被排列重复占满，导致最终 topN 全是同一注组合。
    // 这里按「号码集合」去重，让 beam 宽度用于真正不同的组合。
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
    return {
      combo: sortedCombo,
      partialScore: s.partialScore,
      penalties,
      finalScore: s.partialScore - totalPenalty,
    };
  });

  full.sort((a, b) => b.finalScore - a.finalScore);
  return full.slice(0, topN);
}
