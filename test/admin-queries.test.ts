import './_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { upsertGame } from '../src/lib/db/upsert.js';
import { queryAdminListGames, queryRecentFetchTimes } from '../app/lib/admin-queries.js';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('queryAdminListGames', () => {
  it('seed 2 games + 各 1 draw，返回 2 行且字段齐全', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertGame(pool, { code: '3d', name: '福彩3D', source: 'zhcw' });
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES ('ssq', '2024001', '2024-01-01', '["01"]', '["02"]', '2024-01-01T00:00:00Z'),
              ('3d',  '2024001', '2024-01-02', '["1"]',  '[]',     '2024-01-02T00:00:00Z')`,
    );
    const rows = await queryAdminListGames(pool);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      code: '3d',
      name: '福彩3D',
      source: 'zhcw',
      count: 1,
      first_issue_date: null, // 未跑 backfillFirstIssueDate
      last_draw_date: '2024-01-02',
      last_fetched_at: '2024-01-02T00:00:00Z',
    });
    expect(rows[1]).toMatchObject({ code: 'ssq', count: 1 });
  });
});

describe('queryRecentFetchTimes', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('同 gameCode 多 fetched_at：按 fetched_at DESC 去重', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES
         ('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T10:00:00Z'),
         ('ssq','2024002','2024-01-02','["03"]','["04"]','2024-01-01T10:00:00Z'),
         ('ssq','2024003','2024-01-03','["05"]','["06"]','2024-01-03T10:00:00Z')`,
    );
    const rows = await queryRecentFetchTimes(pool, 'ssq');
    expect(rows).toHaveLength(2); // 两个不同 fetched_at
    expect(rows[0]!.fetched_at).toBe('2024-01-03T10:00:00Z');
    expect(rows[0]!.issues).toBe(1);
    expect(rows[1]!.fetched_at).toBe('2024-01-01T10:00:00Z');
    expect(rows[1]!.issues).toBe(2);
  });

  it('默认 limit = 5：seed 7 次采集只返回 5 条', async () => {
    const pool = getTestPool();
    for (let i = 0; i < 7; i++) {
      await pool.query(
        `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
         VALUES (?, ?, '2024-01-01', '["01"]', '["02"]', ?)`,
        ['ssq', `202400${i}`, `2024-01-0${(i % 9) + 1}T${String(i).padStart(2, '0')}:00:00Z`],
      );
    }
    const rows = await queryRecentFetchTimes(pool, 'ssq');
    expect(rows).toHaveLength(5);
    // 第一行 fetched_at 必须最大（latest）
    const maxFetched = rows.map(r => r.fetched_at).reduce((a, b) => (a > b ? a : b));
    expect(rows[0]!.fetched_at).toBe(maxFetched);
  });
});