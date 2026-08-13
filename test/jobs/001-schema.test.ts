import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { applyMigrations, applyIndexes } from '../../src/lib/db/schema-mysql.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../../src/lib/sources/types.js';

const fixture: NormalizedDraw = {
  gameCode: 'ssq',
  issue: '2026001',
  drawDate: '2026-01-01',
  numbersMain: ['01','02','03','04','05','06'],
  numbersSpecial: ['07'],
  salesAmount: null, poolAmount: null,
  prizeTiers: [], winnerRegions: [],
  sourceRef: 'data/raw/ssq/1.json',
};

describe('schema 002: jobs 表 + draws.batch_id', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('jobs 表存在且含必要列', async () => {
    const pool = getTestPool();
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'jobs'`,
    ) as [Array<{ name: string }>, unknown];
    const names = cols.map(c => c.name);
    expect(names).toEqual(expect.arrayContaining([
      'job_uuid','game_code','scope','batch_id','status',
      'trigger_user_id','started_at','finished_at','pid','log_path',
      'exit_code','error','options',
    ]));
  });

  it('draws.batch_id 列存在且默认 NULL', async () => {
    const pool = getTestPool();
    type Col = { name: string; column_default: string | null; is_nullable: string };
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS name, COLUMN_DEFAULT AS column_default, IS_NULLABLE AS is_nullable
       FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws'`,
    ) as [Col[], unknown];
    const c = cols.find(col => col.name === 'batch_id');
    expect(c).toBeDefined();
    expect(c!.column_default).toBeNull();
    expect(c!.is_nullable).toBe('YES');
  });
});

describe('已存在的旧库（无 batch_id）', () => {
  // MySQL migration equivalent of the SQLite-era legacy-DB test: drop the
  // batch_id column on the test schema, then call applyMigrations + applyIndexes
  // (the same functions production ensureSchema calls on boot) and confirm the
  // column + index reappear. We use the test pool throughout so we never touch
  // the production lottery schema.
  let pool: ReturnType<typeof getTestPool>;
  let beforeCols: string[];

  beforeEach(async () => {
    pool = getTestPool();
    await truncateAllTables(pool);
    await pool.query(`ALTER TABLE draws DROP COLUMN batch_id`);
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws'`,
    ) as [Array<{ name: string }>, unknown];
    beforeCols = cols.map(c => c.name);
  });

  // 恢复 batch_id 列：测试用 DROP COLUMN 模拟「旧库」。MySQL 5.7 没有
  // ADD COLUMN IF NOT EXISTS（8.0+ 才有），所以查 INFORMATION_SCHEMA 确认
  // 列不存在再 ADD。applyMigrations 内部就是同样的查表逻辑。
  afterEach(async () => {
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws' AND COLUMN_NAME = 'batch_id'`,
    ) as [Array<{ COLUMN_NAME: string }>, unknown];
    if (cols.length === 0) {
      await pool.query(`ALTER TABLE draws ADD COLUMN batch_id VARCHAR(64) DEFAULT NULL`);
    }
  });

  it('applyMigrations 不抛错并给 draws 加上 batch_id 列', async () => {
    expect(beforeCols).not.toContain('batch_id');
    await applyMigrations(pool);
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws'`,
    ) as [Array<{ name: string }>, unknown];
    expect(cols.map(c => c.name)).toContain('batch_id');
  });

  it('迁移后 idx_draws_batch 索引存在', async () => {
    await applyMigrations(pool);
    await applyIndexes(pool);
    const [idx] = await pool.query(
      `SELECT INDEX_NAME AS name FROM information_schema.statistics
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws'
         AND INDEX_NAME = 'idx_draws_batch' LIMIT 1`,
    ) as [Array<{ name: string }>, unknown];
    expect(idx[0]).toBeDefined();
  });

  it('applyMigrations 幂等：第二次调用不重复 ALTER', async () => {
    await applyMigrations(pool);
    await applyMigrations(pool);
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draws'
         AND COLUMN_NAME = 'batch_id'`,
    ) as [Array<{ name: string }>, unknown];
    expect(cols).toHaveLength(1);
  });
});

describe('upsertDraws 第三个参数 batchId', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('写入每行', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws(pool, [fixture, { ...fixture, issue: '2026002' }], 'batch-abc');
    const [rows] = await pool.query(
      `SELECT issue, batch_id FROM draws ORDER BY issue`,
    ) as [Array<{ issue: string; batch_id: string }>, unknown];
    expect(rows).toEqual([
      { issue: '2026001', batch_id: 'batch-abc' },
      { issue: '2026002', batch_id: 'batch-abc' },
    ]);
  });

  it('不传 batchId 时 batch_id 为 NULL', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws(pool, [fixture]);
    const [rows] = await pool.query(
      `SELECT batch_id FROM draws`,
    ) as [Array<{ batch_id: string | null }>, unknown];
    expect(rows[0]!.batch_id).toBeNull();
  });
});