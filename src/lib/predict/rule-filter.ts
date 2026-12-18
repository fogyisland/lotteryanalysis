import type { RulePenalty, RuleRanges, RuleWeights } from './types';

// Define "hot" for ssq-style lotteries: top 33% of numbers by count in last 30 draws.
// For 6-of-33 with 30 draws: each number appears ~5.5 times on average; hot = top 11.

const HOT_LOOKBACK = 30;
const HOT_PERCENTILE = 0.33;

export function identifyHotNumbers(draws: number[][]): Set<number> {
  const recent = draws.slice(-HOT_LOOKBACK);
  if (recent.length === 0) return new Set();
  const counts = new Map<number, number>();
  for (const draw of recent) {
    for (const num of draw) counts.set(num, (counts.get(num) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const cutoff = Math.max(1, Math.floor(sorted.length * HOT_PERCENTILE));
  const hotSet = new Set<number>();
  for (let i = 0; i < cutoff; i++) hotSet.add(sorted[i]![0]);
  return hotSet;
}

export function computePenalties(
  combo: number[],
  draws: number[][],
  ranges: RuleRanges | null,
  weights: RuleWeights,
  precomputedHot?: Set<number>,
): RulePenalty[] {
  if (!ranges) return [];
  const penalties: RulePenalty[] = [];

  if (ranges.hotColdRatio) {
    const hot = precomputedHot ?? identifyHotNumbers(draws);
    const hotCount = combo.filter((n) => hot.has(n)).length;
    const lo = ranges.hotColdRatio[0];
    const hi = ranges.hotColdRatio[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (hotCount < lo) violation = (lo - hotCount) / span;
    else if (hotCount > hi) violation = (hotCount - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'hotColdRatio', violation, weighted: violation * weights.hotColdRatio });
    }
  }

  if (ranges.oddEven) {
    const oddCount = combo.filter((n) => n % 2 === 1).length;
    const lo = ranges.oddEven[0];
    const hi = ranges.oddEven[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (oddCount < lo) violation = (lo - oddCount) / span;
    else if (oddCount > hi) violation = (oddCount - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'oddEven', violation, weighted: violation * weights.oddEven });
    }
  }

  if (ranges.sumRange) {
    const sum = combo.reduce((a, b) => a + b, 0);
    const lo = ranges.sumRange[0];
    const hi = ranges.sumRange[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (sum < lo) violation = (lo - sum) / span;
    else if (sum > hi) violation = (sum - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'sumRange', violation, weighted: violation * weights.sumRange });
    }
  }

  if (ranges.span) {
    const span = Math.max(...combo) - Math.min(...combo);
    const lo = ranges.span[0];
    const hi = ranges.span[1];
    const spanWidth = Math.max(1, hi - lo);
    let violation = 0;
    if (span < lo) violation = (lo - span) / spanWidth;
    else if (span > hi) violation = (span - hi) / spanWidth;
    if (violation > 0) {
      penalties.push({ rule: 'span', violation, weighted: violation * weights.span });
    }
  }

  return penalties;
}