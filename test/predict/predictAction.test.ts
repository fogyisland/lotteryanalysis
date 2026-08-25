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
  // Seed 30 random ssq draws
  for (let i = 0; i < 30; i++) {
    const draw = new Set<number>();
    while (draw.size < 6) draw.add(Math.floor(Math.random() * 33) + 1);
    const numbersMain = JSON.stringify([...draw].sort((a, b) => a - b));
    const issue = `2026${String(i + 1).padStart(3, '0')}`;
    const drawDate = new Date(2026, 0, i + 1).toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['ssq', issue, drawDate, numbersMain, '[]', new Date().toISOString()]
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
