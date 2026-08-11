import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb, type Db } from '../src/lib/db/client.js';
import { upsertGame } from '../src/lib/db/upsert.js';
import { queryAdminListGames, queryRecentFetchTimes } from '../app/lib/admin-queries.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(overrides: Partial<NormalizedDraw> = {}): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue: '2024001',
    drawDate: '2024-01-01',
    numbersMain: ['01'],
    numbersSpecial: ['02'],
    salesAmount: 0,
    poolAmount: 0,
    prizeTiers: [],
    winnerRegions: [],
    sourceRef: null,
    ...overrides,
  };
}

describe('queryAdminListGames', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('seed 2 games + 各 1 draw，返回 2 行且字段齐全', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertGame(db, { code: '3d', name: '福彩3D', source: 'zhcw' });
    db.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES ('ssq', '2024001', '2024-01-01', '["01"]', '["02"]', '2024-01-01T00:00:00Z'),
             ('3d',  '2024001', '2024-01-02', '["1"]',  '[]',     '2024-01-02T00:00:00Z')
    `).run();
    const rows = queryAdminListGames(db);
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
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  beforeEach(() => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('同 gameCode 多 fetched_at：按 fetched_at DESC 去重', () => {
    db!.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES
        ('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T10:00:00Z'),
        ('ssq','2024002','2024-01-02','["03"]','["04"]','2024-01-01T10:00:00Z'),
        ('ssq','2024003','2024-01-03','["05"]','["06"]','2024-01-03T10:00:00Z')
    `).run();
    const rows = queryRecentFetchTimes(db!, 'ssq');
    expect(rows).toHaveLength(2); // 两个不同 fetched_at
    expect(rows[0]!.fetched_at).toBe('2024-01-03T10:00:00Z');
    expect(rows[0]!.issues).toBe(1);
    expect(rows[1]!.fetched_at).toBe('2024-01-01T10:00:00Z');
    expect(rows[1]!.issues).toBe(2);
  });

  it('默认 limit = 5：seed 7 次采集只返回 5 条', () => {
    const stmt = db!.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES (?, ?, '2024-01-01', '["01"]', '["02"]', ?)
    `);
    for (let i = 0; i < 7; i++) stmt.run('ssq', `202400${i}`, `2024-01-0${(i % 9) + 1}T${String(i).padStart(2, '0')}:00:00Z`);
    const rows = queryRecentFetchTimes(db!, 'ssq');
    expect(rows).toHaveLength(5);
    // 第一行 fetched_at 必须最大（latest）
    const maxFetched = rows.map(r => r.fetched_at).reduce((a, b) => (a > b ? a : b));
    expect(rows[0]!.fetched_at).toBe(maxFetched);
  });
});
