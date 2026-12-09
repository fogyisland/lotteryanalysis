import { describe, expect, it } from 'vitest';
import {
  binomial,
  buildCompoundTickets,
  combinations,
  MAX_EXPANDED_BETS,
} from '../../src/lib/predict/compound';
import type { SpecialResult } from '../../src/lib/predict/types';
import type { TopCombination } from '../../src/lib/predict/types';

function combo(main: number[], finalScore = 0): TopCombination {
  return { combo: main, partialScore: finalScore, penalties: [], finalScore };
}

function specialResult(topPicks: number[], pickCount: number, scores?: number[]): SpecialResult {
  const min = 1;
  const max = pickCount === 2 ? 12 : 33;
  const perNumberScores = Array.from({ length: max - min + 1 }, (_, i) => ({
    num: min + i,
    score: scores?.[i] ?? (topPicks.includes(min + i) ? 0.3 : 0.05),
  }));
  return {
    label: pickCount === 2 ? '后区' : '蓝球',
    min,
    max,
    pickCount,
    perNumberScores,
    topPicks,
    weightsUsed: { bayes: 0.6, markov: 0.4 },
    providerVersions: { bayes: 'v1', markov: 'v1' },
    correlation: {
      totalDraws: 10,
      odd: 5,
      even: 5,
      small: 5,
      large: 5,
      center: 8,
      repeatDraws: 1,
      paritySync: 5,
      parityTotal: 10,
      transitions: [],
      values: [],
    },
  };
}

describe('binomial / combinations', () => {
  it('computes C(n, k) for the compound shapes', () => {
    expect(binomial(7, 6)).toBe(7);
    expect(binomial(2, 1)).toBe(2);
    expect(binomial(11, 6)).toBe(462);
    expect(binomial(0, 0)).toBe(1);
    expect(binomial(3, 4)).toBe(0);
  });

  it('enumerates combinations in a stable order', () => {
    expect(combinations([1, 2, 3], 2)).toEqual([[1, 2], [1, 3], [2, 3]]);
    expect(combinations([1, 2, 3], 0)).toEqual([[]]);
    expect(combinations([1, 2, 3], 4)).toEqual([]);
  });
});

describe('buildCompoundTickets', () => {
  const mainScores = Array.from({ length: 33 }, (_, i) => (i === 0 ? 0.3 : 0.02));

  it('returns nothing when no extra numbers are configured', () => {
    const tickets = buildCompoundTickets(
      [combo([1, 2, 3, 4, 5, 6])],
      mainScores,
      { min: 1, max: 33, pickCount: 6 },
      specialResult([5], 1),
      { mainExtra: 0, specialExtra: 0 },
    );
    expect(tickets).toHaveLength(0);
  });

  it('expands ssq 7+2 to 14 bets', () => {
    const tickets = buildCompoundTickets(
      [combo([1, 2, 3, 4, 5, 6], 10)],
      mainScores,
      { min: 1, max: 33, pickCount: 6 },
      specialResult([5], 1),
      { mainExtra: 1, specialExtra: 1 },
    );

    expect(tickets).toHaveLength(1);
    const ticket = tickets[0]!;
    expect(ticket.main).toHaveLength(7);
    expect(ticket.special).toHaveLength(2);
    expect(ticket.betCount).toBe(14);
    expect(ticket.expanded).toHaveLength(14);
    expect(ticket.truncated).toBe(false);
    ticket.expanded.forEach((bet) => {
      expect(bet.main).toHaveLength(6);
      expect(bet.special).toHaveLength(1);
    });
  });

  it('expands dlt 6+3 to 18 bets', () => {
    const tickets = buildCompoundTickets(
      [combo([1, 2, 3, 4, 5], 10)],
      Array.from({ length: 35 }, (_, i) => (i < 6 ? 0.2 : 0.01)),
      { min: 1, max: 35, pickCount: 5 },
      specialResult([3, 7], 2),
      { mainExtra: 1, specialExtra: 1 },
    );

    expect(tickets).toHaveLength(1);
    const ticket = tickets[0]!;
    expect(ticket.main).toHaveLength(6);
    expect(ticket.special).toHaveLength(3);
    expect(ticket.betCount).toBe(18);
    expect(ticket.expanded).toHaveLength(18);
    ticket.expanded.forEach((bet) => {
      expect(bet.main).toHaveLength(5);
      expect(bet.special).toHaveLength(2);
    });
  });

  it('caps the expanded detail but keeps the true bet count', () => {
    const tickets = buildCompoundTickets(
      [combo([1, 2, 3, 4, 5, 6], 10)],
      mainScores,
      { min: 1, max: 33, pickCount: 6 },
      specialResult([5], 1),
      { mainExtra: 5, specialExtra: 1 },
    );

    const ticket = tickets[0]!;
    expect(ticket.main).toHaveLength(11);
    expect(ticket.betCount).toBe(binomial(11, 6) * 2);
    expect(ticket.expanded).toHaveLength(MAX_EXPANDED_BETS);
    expect(ticket.truncated).toBe(true);
  });

  it('generates at most three tickets (top three combos)', () => {
    const combos = [
      combo([1, 2, 3, 4, 5, 6], 10),
      combo([2, 3, 4, 5, 6, 7], 9),
      combo([3, 4, 5, 6, 7, 8], 8),
      combo([4, 5, 6, 7, 8, 9], 7),
    ];
    const tickets = buildCompoundTickets(
      combos,
      mainScores,
      { min: 1, max: 33, pickCount: 6 },
      specialResult([5], 1),
      { mainExtra: 1, specialExtra: 0 },
    );
    expect(tickets).toHaveLength(3);
    expect(tickets.map((t) => t.rank)).toEqual([1, 2, 3]);
  });
});
