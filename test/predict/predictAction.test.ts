import { describe, expect, it, beforeEach, vi } from 'vitest';
import { predictAction } from '../../app/game/[code]/predict/actions';
import { truncateAllTables } from '../_lib/truncate';
import { getTestPool } from '../setup';

// DlProvider tries to lazy-load @tensorflow/tfjs-node, which fails in the
// vitest worker (native bindings). Suppress the expected warn so the test
// output stays clean.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  // Seed ssq game
  await pool.query(
    `INSERT INTO games (code, name, source) VALUES (?, ?, ?)`,
    ['ssq', '双色球', 'cwl']
  );
  // Seed 30 random ssq draws（带蓝球，用于特别号分支）
  for (let i = 0; i < 30; i++) {
    const draw = new Set<number>();
    while (draw.size < 6) draw.add(Math.floor(Math.random() * 33) + 1);
    const numbersMain = JSON.stringify([...draw].sort((a, b) => a - b));
    const blue = (i % 16) + 1;
    const numbersSpecial = JSON.stringify([blue]);
    const issue = `2026${String(i + 1).padStart(3, '0')}`;
    const drawDate = new Date(2026, 0, i + 1).toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['ssq', issue, drawDate, numbersMain, numbersSpecial, new Date().toISOString()]
    );
  }
});

describe('predictAction', () => {
  it('returns valid PredictResult for ssq with manual weights', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.4, markov: 0.3, dl: 0.3 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.perNumberScores).toHaveLength(33);
      expect(result.topCombinations).toHaveLength(5);
      result.topCombinations.forEach((c) => {
        expect(c.combo).toHaveLength(6);
      });
      expect(result.weightsUsed.bayes).toBeCloseTo(0.4, 5);
    }
  });

  it('predicts the ssq blue ball and attaches it to every combination', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.4, markov: 0.3, dl: 0.3 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.special).not.toBeNull();
    const special = result.special!;
    expect(special.label).toBe('蓝球');
    expect(special.min).toBe(1);
    expect(special.max).toBe(16);
    expect(special.pickCount).toBe(1);
    expect(special.perNumberScores).toHaveLength(16);
    expect(special.topPicks).toHaveLength(1);
    expect(special.correlation.totalDraws).toBe(30);

    result.topCombinations.forEach((c) => {
      expect(c.special).toEqual(special.topPicks);
    });
    expect(result.compoundTickets).toHaveLength(0);
  });

  it('expands compound tickets when extra numbers are configured', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.4, markov: 0.3, dl: 0.3 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
      compound: { mainExtra: 1, specialExtra: 1 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.compoundTickets).toHaveLength(3);
    for (const ticket of result.compoundTickets) {
      expect(ticket.main).toHaveLength(7);
      expect(ticket.special).toHaveLength(2);
      expect(ticket.mainPick).toBe(6);
      expect(ticket.specialPick).toBe(1);
      expect(ticket.betCount).toBe(14);
      expect(ticket.expanded).toHaveLength(14);
      expect(ticket.truncated).toBe(false);
      ticket.expanded.forEach((bet) => {
        expect(bet.main).toHaveLength(6);
        expect(bet.special).toHaveLength(1);
      });
    }
  });

  it('rejects out-of-range compound extras', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.4, markov: 0.3, dl: 0.3 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
      compound: { mainExtra: 6, specialExtra: 0 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_params');
  });

  it('returns invalid_weights on bad sum', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.5, markov: 0.5, dl: 0.5 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_weights');
  });

  it('returns invalid_params on bad gamma', async () => {
    const result = await predictAction('ssq', {
      mode: 'adaptive',
      adaptive: { gamma: -1, K: 200 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_params');
  });
});
