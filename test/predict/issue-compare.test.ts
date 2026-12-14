// 最近 N 期的逐期对比 + 保留策略（pruneOldPredictions / getIssueComparison）。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  pruneOldPredictions,
  getIssueComparison,
  PREDICTION_KEEP_ISSUES,
  PENDING_MAX_AGE_DAYS,
} from '../../src/lib/predict/version-eval';

const GAME = 'ssq';

/** 插一条已打分的预测记录。 */
async function insertScored(
  version: string,
  issue: string,
  hits: number,
  opts: { isCurrent?: boolean; specialHit?: number | null; brier?: number | null } = {},
): Promise<void> {
  const pool = getTestPool();
  await pool.query(
    `INSERT INTO model_predictions
       (game_code, version, is_current, predicted_at, issue, draw_date,
        top_combos, special_picks, hits, special_hit, scored_at, probabilities, brier)
     VALUES (?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, NOW(), ?, ?)`,
    [
      GAME,
      version,
      opts.isCurrent ? 1 : 0,
      issue,
      `2026-01-${issue.slice(-2)}`,
      JSON.stringify([[1, 2, 3, 4, 5, 6]]),
      JSON.stringify([7]),
      hits,
      opts.specialHit === undefined ? 1 : opts.specialHit,
      JSON.stringify([0.1, 0.2, 0.3, 0.05, 0.1, 0.25]),
      opts.brier === undefined ? 0.2 : opts.brier,
    ],
  );
}

/** 插一条还没打分的预测记录（predicted_at 可指定，用于测过期清理）。 */
async function insertPending(
  version: string,
  ageDays = 0,
  targetIssue: string | null = null,
): Promise<void> {
  const pool = getTestPool();
  await pool.query(
    `INSERT INTO model_predictions
       (game_code, version, is_current, predicted_at, top_combos, special_picks, probabilities, target_issue)
     VALUES (?, ?, 0, DATE_SUB(NOW(), INTERVAL ? DAY), ?, ?, ?, ?)`,
    [
      GAME,
      version,
      ageDays,
      JSON.stringify([[1, 2, 3, 4, 5, 6]]),
      JSON.stringify([7]),
      JSON.stringify([0.1, 0.2, 0.3, 0.05, 0.1, 0.25]),
      targetIssue,
    ],
  );
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('保留策略：只留最近 N 期', () => {
  it('超出窗口的已打分记录被清掉，窗口内留下', async () => {
    const pool = getTestPool();
    // 多造 2 期：窗口外的 2 期应该被删，其余留下
    for (let i = 1; i <= PREDICTION_KEEP_ISSUES + 2; i++) {
      await insertScored('current', `2026${String(i).padStart(3, '0')}`, 2);
    }

    const removed = await pruneOldPredictions(pool, GAME);

    const [rows] = await pool.query(
      'SELECT issue FROM model_predictions WHERE game_code = ? ORDER BY issue ASC',
      [GAME],
    );
    const issues = (rows as Array<{ issue: string }>).map((r) => r.issue);
    expect(issues).toHaveLength(PREDICTION_KEEP_ISSUES);
    expect(issues[0]).toBe('2026003');   // 最旧的两期被删
    expect(issues[issues.length - 1]).toBe(`2026${String(PREDICTION_KEEP_ISSUES + 2).padStart(3, '0')}`);
    expect(removed).toBe(2);
  });

  it('长期没打分的记录会被清掉（近期的不动）', async () => {
    const pool = getTestPool();
    await insertPending('current', PENDING_MAX_AGE_DAYS + 10);
    await insertPending('current', 1);
    await insertScored('current', '2026001', 2);

    const removed = await pruneOldPredictions(pool, GAME);

    const [rows] = await pool.query(
      'SELECT predicted_at FROM model_predictions WHERE game_code = ?',
      [GAME],
    );
    expect(rows).toHaveLength(2); // 近期 pending + 已打分那条
    expect(removed).toBe(1);
  });

  it('同一期同一版本跑多次 → 只留最新那条', async () => {
    const pool = getTestPool();
    await insertScored('current', '2026002', 1);
    await insertScored('current', '2026002', 5);
    await insertScored('v-old', '2026002', 2);

    await pruneOldPredictions(pool, GAME);

    const [rows] = await pool.query(
      'SELECT version, hits FROM model_predictions WHERE game_code = ? ORDER BY version',
      [GAME],
    );
    expect(rows).toHaveLength(2);
    const current = (rows as Array<{ version: string; hits: number }>)
      .find((r) => r.version === 'current')!;
    expect(current.hits).toBe(5); // 保留的是后插入的那次
  });

  it('保留期数可调', async () => {
    const pool = getTestPool();
    for (let i = 1; i <= 5; i++) {
      await insertScored('current', `2026${String(i).padStart(3, '0')}`, 1);
    }
    await pruneOldPredictions(pool, GAME, 2);
    const [rows] = await pool.query(
      'SELECT issue FROM model_predictions WHERE game_code = ?',
      [GAME],
    );
    expect(rows).toHaveLength(2);
  });
});

describe('逐期对比', () => {
  it('每一期一行、每个模型一格，含号码与命中数', async () => {
    const pool = getTestPool();
    await insertScored('current', '2026002', 3, { isCurrent: true, brier: 0.11 });
    await insertScored('v-old', '2026002', 1, { brier: 0.33 });
    await insertScored('current', '2026001', 2, { isCurrent: true, brier: 0.22 });

    const rows = await getIssueComparison(pool, GAME);

    expect(rows).toHaveLength(2);
    // 新的期在前
    expect(rows[0]!.issue).toBe('2026002');
    expect(rows[1]!.issue).toBe('2026001');

    const cells = rows[0]!.cells;
    expect(cells).toHaveLength(2);
    const current = cells.find((c) => c.isCurrent)!;
    const old = cells.find((c) => !c.isCurrent)!;
    expect(current.numbers).toEqual([1, 2, 3, 4, 5, 6]);
    expect(current.special).toEqual([7]);
    expect(current.hits).toBe(3);
    expect(current.specialHit).toBe(true);
    expect(current.brier).toBeCloseTo(0.11, 5);
    expect(old.hits).toBe(1);
  });

  it('待开奖的预测按目标期号归组，实际号码留空', async () => {
    const pool = getTestPool();
    // 还没开奖：issue 为空，靠 target_issue 归组
    await insertPending('current', 0, '2026143');
    await insertPending('v-old', 0, '2026143');

    const rows = await getIssueComparison(pool, GAME);

    expect(rows).toHaveLength(1);
    expect(rows[0]!.issue).toBe('2026143');
    expect(rows[0]!.actualMain).toEqual([]);
    expect(rows[0]!.cells).toHaveLength(2);
    expect(rows[0]!.cells[0]!.hits).toBeNull();
    expect(rows[0]!.cells[0]!.numbers).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('同一期同一版本跑多次 → 只取最新那条', async () => {
    const pool = getTestPool();
    await insertScored('current', '2026002', 1);
    await insertScored('current', '2026002', 5); // 后插的 = 更新的一次

    const rows = await getIssueComparison(pool, GAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cells).toHaveLength(1);
    expect(rows[0]!.cells[0]!.hits).toBe(5);
  });

  it('完全没有记录 → 空数组（不是报错）', async () => {
    const pool = getTestPool();
    expect(await getIssueComparison(pool, GAME)).toEqual([]);
  });

  it('只取最近 N 期', async () => {
    const pool = getTestPool();
    for (let i = 1; i <= 5; i++) {
      await insertScored('current', `2026${String(i).padStart(3, '0')}`, 1);
    }
    const rows = await getIssueComparison(pool, GAME, 2);
    expect(rows.map((r) => r.issue)).toEqual(['2026005', '2026004']);
  });
});
