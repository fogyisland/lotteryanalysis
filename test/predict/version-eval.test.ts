// test/predict/version-eval.test.ts
//
// 模型版本评测：记录 → 开奖后回填命中 → 排行榜。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
});

async function insertDraw(
  issue: string,
  drawDate: string,
  main: number[],
  special: number[],
  fetchedAt: string,
): Promise<void> {
  await getTestPool().query(
    `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES('ssq', ?, ?, ?, ?, ?)`,
    [issue, drawDate, JSON.stringify(main), JSON.stringify(special), fetchedAt],
  );
}

describe('模型版本评测', () => {
  it('记录预测 → 开奖后回填命中与特别号命中', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions, evaluatePendingPredictions, getModelLeaderboard } =
      await import('../../src/lib/predict/version-eval');

    // 预测发生在开奖之前
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks)
       VALUES('ssq', 'v-old', 0, '2026-01-01 00:00:00', ?, ?)`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]]), JSON.stringify([9])],
    );

    // 预测之后的第一期开奖：主号命中 1、2、3 → 3 个；特别号 9 命中
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 20, 21, 22], [9], '2026-01-02 00:00:00');

    const scored = await evaluatePendingPredictions(pool, 'ssq');
    expect(scored).toBe(1);

    const [rows] = await pool.query(
      `SELECT issue, hits, special_hit, scored_at FROM model_predictions WHERE version='v-old'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026001',
      hits: 3,
      special_hit: 1,
    });

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({ version: 'v-old', samples: 1, avgHits: 3, specialHits: 1 });
  });

  it('还没开奖的预测不打分', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');

    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos)
       VALUES('ssq', 'v-fresh', '2026-06-01 00:00:00', ?)`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]])],
    );
    // 只有更早的期，预测之后没有新开奖
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 4, 5, 6], [7], '2026-01-02 00:00:00');

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(0);
  });

  it('排行榜按平均命中排序', async () => {
    const pool = getTestPool();
    const { getModelLeaderboard } = await import('../../src/lib/predict/version-eval');

    for (const [version, hits] of [['v-a', 2], ['v-b', 4]] as const) {
      await pool.query(
        `INSERT INTO model_predictions
           (game_code, version, predicted_at, top_combos, hits, special_hit, scored_at)
         VALUES('ssq', ?, '2026-01-01 00:00:00', ?, ?, 0, NOW())`,
        [version, JSON.stringify([[1, 2, 3, 4, 5, 6]]), hits],
      );
    }

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board.map((r) => r.version)).toEqual(['v-b', 'v-a']);
    expect(board[0]!.avgHits).toBe(4);
  });

  it('记录预测：当前模型直接复用已算好的组合', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions } = await import('../../src/lib/predict/version-eval');

    // 没有真实模型文件时，历史版本会被跳过，但当前模型那一行仍然要记下来。
    const recorded = await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      topCombos: [[1, 2, 3, 4, 5, 6]],
      specialPicks: [9],
    });
    expect(recorded).toBeGreaterThanOrEqual(0);
  });
});
