import type { RuleRanges, RuleWeights, TopCombination } from './types';
import { computePenalties } from './rule-filter';

interface BeamState {
  combo: number[];
  partialScore: number; // Σ ln(score)
}

export function generateTopCombinations(
  scores: number[],
  pickCount: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  draws: number[][] = [],
  beamWidth: number = 100
): TopCombination[] {
  const N = scores.length;
  if (N === 0 || pickCount === 0) return [];

  // Candidate pool: top (pickCount + 10) scores (capped at N)
  const poolSize = Math.min(N, pickCount + 10);
  const sortedIdx = scores
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s)
    .slice(0, poolSize)
    .map((x) => x.i + 1); // 1-indexed

  // Beam search
  let beam: BeamState[] = [{ combo: [], partialScore: 0 }];
  for (let slot = 0; slot < pickCount; slot++) {
    const next: BeamState[] = [];
    for (const state of beam) {
      for (const num of sortedIdx) {
        if (state.combo.includes(num)) continue;
        const scoreVal = scores[num - 1]!;
        const nextScore = state.partialScore + Math.log(Math.max(scoreVal, 1e-10));
        next.push({ combo: [...state.combo, num], partialScore: nextScore });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    beam = next.slice(0, beamWidth);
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
