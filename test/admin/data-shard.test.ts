// 后台「数据管理」的分片筛选：遗留分片保留可查，但不与现行数据混算。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  countAdminDraws,
  queryAdminDraws,
  queryAdminDrawsForExport,
} from '../../app/lib/admin-data';

async function insertDraws(
  gameCode: string,
  issuePrefix: string,
  count: number,
  dateOf: (index: number) => string,
): Promise<void> {
  const pool = getTestPool();
  const values: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < count; i++) {
    values.push('(?, ?, ?, ?, ?, NOW())');
    params.push(
      gameCode,
      `${issuePrefix}${String(i).padStart(3, '0')}`,
      dateOf(i),
      JSON.stringify([1, 2, 3, 4, 5]),
      JSON.stringify([6, 7]),
    );
  }
  await pool.query(
    `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES ${values.join(', ')}`,
    params,
  );
}

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  await pool.query(
    "INSERT IGNORE INTO games (code, name, source) VALUES ('dlt', '超级大乐透', 'test'), ('ssq', '双色球', 'test')",
  );
});

describe('后台数据管理的分片筛选', () => {
  beforeEach(async () => {
    // dlt：2013 年（遗留）20 期 + 2015 年（现行）20 期
    await insertDraws('dlt', '130', 20, (i) => `2013-06-${String((i % 28) + 1).padStart(2, '0')}`);
    await insertDraws('dlt', '150', 20, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`);
    // ssq：没有分片，全部都是现行数据
    await insertDraws('ssq', '202', 10, (i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')}`);
  });

  it('默认（全部）→ 40 条 dlt + 10 条 ssq', async () => {
    expect(await countAdminDraws(getTestPool(), { gameCode: 'dlt' })).toBe(40);
    expect(await countAdminDraws(getTestPool())).toBe(50);
  });

  it('只看历史遗留 → 只有 2014 年之前的 dlt', async () => {
    const rows = await queryAdminDraws(getTestPool(), { gameCode: 'dlt', shard: 'legacy' });
    expect(rows).toHaveLength(20);
    for (const row of rows) expect(row.draw_date < '2014-01-01').toBe(true);
    expect(await countAdminDraws(getTestPool(), { gameCode: 'dlt', shard: 'legacy' })).toBe(20);
  });

  it('只看现行 → dlt 只剩 2014 年之后的', async () => {
    const rows = await queryAdminDraws(getTestPool(), { gameCode: 'dlt', shard: 'current' });
    expect(rows).toHaveLength(20);
    for (const row of rows) expect(row.draw_date >= '2014-01-01').toBe(true);
  });

  it('现行筛选不影响没有分片的彩种', async () => {
    const rows = await queryAdminDraws(getTestPool(), { gameCode: 'ssq', shard: 'current' });
    expect(rows).toHaveLength(10);
    // 没有分片的彩种没有遗留片
    expect(await countAdminDraws(getTestPool(), { gameCode: 'ssq', shard: 'legacy' })).toBe(0);
  });

  it('不选彩种时，遗留筛选只命中真正有遗留片的彩种', async () => {
    const rows = await queryAdminDraws(getTestPool(), { shard: 'legacy' });
    expect(rows).toHaveLength(20);
    for (const row of rows) expect(row.game_code).toBe('dlt');
  });

  it('导出沿用同一个分片筛选', async () => {
    const rows = await queryAdminDrawsForExport(getTestPool(), { gameCode: 'dlt', shard: 'legacy' });
    expect(rows).toHaveLength(20);
    for (const row of rows) expect(row.draw_date < '2014-01-01').toBe(true);
  });

  it('分片筛选与其它条件叠加', async () => {
    const rows = await queryAdminDraws(getTestPool(), {
      gameCode: 'dlt',
      shard: 'legacy',
      from: '2013-06-10',
    });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.draw_date >= '2013-06-10').toBe(true);
      expect(row.draw_date < '2014-01-01').toBe(true);
    }
  });
});
