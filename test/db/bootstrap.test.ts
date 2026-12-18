// test/db/bootstrap.test.ts
//
// 「全新部署」的启动路径验证。
//
// 与其它测试文件不同，这里不用共享的 test schema，而是在测试内部建一个
// 真正的空 schema，走一遍服务器首启的完整流程：
//
//   1. ensureSchema 等价链路（SCHEMA → applyMigrations → applyIndexes）
//   2. seedDatabase（src/instrumentation.ts 启动时调用的那一个）
//
// 覆盖三个场景：
//   A. 空库 → 建表 → 播种 → 8 个彩种 + 12 个设置键，元数据齐全
//   B. 再播种一次 → 完全幂等（0 新增 / 0 补齐 / 0 修改）
//   C. 老库（games 表没有玩法元数据列）→ 迁移补列 → 播种回填，且不覆盖 source
//
// 这条路径在 CI/开发机上最容易漏：老库上有 seed 兜底，新库上没跑过。

import { describe, it, expect, afterAll, vi } from 'vitest';
import { createPool, type Pool } from 'mysql2/promise';
import '../_lib/mock-client.js';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { getPoolConfig } from '../../src/lib/db/config';
import { SCHEMA, applyIndexes, applyMigrations } from '../../src/lib/db/schema-mysql';
import {
  seedDatabase,
  seedGames,
  seedSettings,
  normalizeGameSources,
} from '../../src/lib/db/seed';

/**
 * 把后台采集控制页的 `adminListGames` 换成「返回空列表」，好让它走进
 * 「games 表为空 → 自动补齐」的分支（否则它读的是 mock-client 换上的测试库，
 * 里面已经有数据，走不到那个分支）。
 */
vi.mock('../../app/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../app/lib/db')>();
  return { ...actual, adminListGames: vi.fn(async () => []) };
});

// app/lib/db.ts 带 'server-only' 标记（防止误用在客户端组件），
// vitest 没有 Next 的模块别名，直接 mock 掉。
vi.mock('server-only', () => ({}));

// 页面里的客户端组件（CollectControls / RecentJobs）用了 useRouter，
// renderToString 不在请求上下文里，必须 mock。
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const scratchSchemas: string[] = [];

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** 不带 database 的管理连接，用于 CREATE / DROP DATABASE。 */
function adminPool() {
  const { database: _database, ...admin } = getPoolConfig();
  return createPool(admin);
}

/** 建一个真正的空 schema，并返回绑定了它的连接池。 */
async function createScratchPool(label: string): Promise<Pool> {
  const schemaName = `lottery_boot_${label}_${Date.now()}_${randomSuffix()}`;
  scratchSchemas.push(schemaName);
  const admin = adminPool();
  try {
    await admin.query(
      `CREATE DATABASE \`${schemaName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await admin.end();
  }
  return createPool({ ...getPoolConfig(), database: schemaName });
}

/** src/lib/db/client.ts#ensureSchema 的等价链路（那个函数用模块级 pool，无法指向别处）。 */
async function bootstrapSchema(pool: Pool): Promise<void> {
  await pool.query(SCHEMA);
  await applyMigrations(pool);
  await applyIndexes(pool);
}

afterAll(async () => {
  if (scratchSchemas.length === 0) return;
  const admin = adminPool();
  try {
    for (const schema of scratchSchemas) {
      await admin.query(`DROP DATABASE IF EXISTS \`${schema}\``);
    }
  } finally {
    await admin.end();
  }
}, 120_000);

describe('全新部署启动路径', () => {
  it('空库 → 建表 + 播种 → 8 个彩种与 12 个设置键，元数据完整', async () => {
    const pool = await createScratchPool('fresh');
    try {
      await bootstrapSchema(pool);

      const [tables] = await pool.query('SHOW TABLES');
      expect(tables).toHaveLength(18);
      const [evalTables] = await pool.query(
        `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'model_forward_evaluations'`,
      );
      expect(evalTables).toHaveLength(1);

      const seed = await seedDatabase(pool);
      expect(seed.gamesInserted).toBe(8);
      expect(seed.settingsInserted).toBe(12);
      expect(seed.sourcesNormalized).toBe(0);

      const [games] = await pool.query(
        `SELECT code, name, source, category, main_count, main_min, main_max,
                has_special, special_min, special_max, special_count, special_label, rule_ranges
           FROM games ORDER BY code`,
      );
      expect(games).toHaveLength(8);

      const qxc = (games as Array<Record<string, unknown>>).find((g) => g.code === 'qxc')!;
      expect(qxc).toMatchObject({
        name: '七星彩',
        category: '体彩',
        main_count: 6,
        main_min: 0,
        main_max: 9,
        has_special: 1,
        special_min: 0,
        special_max: 14,
        special_count: 1,
        special_label: '特别号',
      });
      // 与 src/lib/lottery/catalog.ts 的 qxc.ruleRanges 一致（2020-10-11 改版后的口径）。
      expect(JSON.parse(String(qxc.rule_ranges))).toEqual({ sumRange: [14, 40], span: [4, 9] });

      const ssq = (games as Array<Record<string, unknown>>).find((g) => g.code === 'ssq')!;
      expect(ssq).toMatchObject({
        name: '双色球',
        category: '福彩',
        main_count: 6,
        main_min: 1,
        main_max: 33,
        special_label: '蓝球',
      });
      expect(String(ssq.source)).toBe('zhcw,cwl');

      const [settings] = await pool.query('SELECT `key` FROM settings');
      const keys = (settings as Array<{ key: string }>).map((r) => r.key).sort();
      expect(keys).toEqual([
        'alerts', 'backup', 'collect', 'cpu', 'notify', 'poll', 'proxy', 'retention', 'schedule', 'site', 'smtp', 'train',
      ]);
    } finally {
      await pool.end();
    }
  }, 60_000);

  it('再播种一次 → 完全幂等', async () => {
    const pool = await createScratchPool('idem');
    try {
      await bootstrapSchema(pool);
      await seedDatabase(pool);

      const second = await seedDatabase(pool);
      expect(second.gamesInserted).toBe(0);
      expect(second.settingsInserted).toBe(0);
      expect(second.sourcesNormalized).toBe(0);

      const [games] = await pool.query('SELECT code FROM games');
      expect(games).toHaveLength(8);
      const [settings] = await pool.query('SELECT `key` FROM settings');
      expect(settings).toHaveLength(12);
    } finally {
      await pool.end();
    }
  }, 60_000);

  it('老库（games 无元数据列）→ 迁移补列 → 播种回填且不覆盖 source', async () => {
    const pool = await createScratchPool('legacy');
    try {
      // 先按当前 DDL 建全套表，再把 games 换成老版本的样子（只有 4 列）。
      // draws / users 等表保持当前结构，模拟「老库只差 games 的新列」。
      await pool.query(SCHEMA);
      await pool.query('SET FOREIGN_KEY_CHECKS = 0');
      await pool.query('DROP TABLE games');
      await pool.query(
        `CREATE TABLE games (
           code             VARCHAR(16)  NOT NULL PRIMARY KEY,
           name             VARCHAR(64)  NOT NULL,
           source           VARCHAR(64)  NOT NULL,
           first_issue_date VARCHAR(32)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      );
      await pool.query('SET FOREIGN_KEY_CHECKS = 1');
      await pool.query(
        `INSERT INTO games (code, name, source) VALUES ('ssq', '双色球', 'zhcw,cwl')`,
      );

      // 迁移：applyMigrations 必须把 10 个元数据列补上。
      await applyMigrations(pool);
      const [columns] = await pool.query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'games'`,
      );
      const columnNames = (columns as Array<{ COLUMN_NAME: string }>).map((c) => c.COLUMN_NAME);
      for (const expected of [
        'category', 'main_count', 'main_min', 'main_max', 'has_special',
        'special_min', 'special_max', 'special_count', 'special_label', 'rule_ranges',
      ]) {
        expect(columnNames, `games 缺列 ${expected}`).toContain(expected);
      }

      // 播种：已有行只刷新静态元数据，source 保持采集后的真实值。
      const inserted = await seedGames(pool);
      expect(inserted).toBe(7); // 只有 ssq 已存在，其余 7 个是新增
      const [rows] = await pool.query(
        `SELECT source, category, main_min, main_max, special_label FROM games WHERE code='ssq'`,
      );
      expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
        source: 'zhcw,cwl',
        category: '福彩',
        main_min: 1,
        main_max: 33,
        special_label: '蓝球',
      });
    } finally {
      await pool.end();
    }
  }, 60_000);

  it('设置键缺失时补齐，已存在的值不被覆盖', async () => {
    const pool = await createScratchPool('settings');
    try {
      await bootstrapSchema(pool);
      await pool.query(
        `INSERT INTO settings(\`key\`, value) VALUES ('collect', '{"recentDraws":99}')`,
      );

      const inserted = await seedSettings(pool);
      expect(inserted).toBe(11); // collect 已存在，其余 11 个补齐
      const [rows] = await pool.query("SELECT value FROM settings WHERE `key` = 'collect'");
      expect(JSON.parse((rows as Array<{ value: string }>)[0]!.value)).toEqual({ recentDraws: 99 });
    } finally {
      await pool.end();
    }
  }, 60_000);

  it('source 里的重复拼接被去重', async () => {
    const pool = await createScratchPool('sources');
    try {
      await bootstrapSchema(pool);
      await pool.query(
        `INSERT INTO games (code, name, source) VALUES ('ssq','双色球','zhcw,cwl,zhcw,cwl')`,
      );
      const fixed = await normalizeGameSources(pool);
      expect(fixed).toBe(1);
      const [rows] = await pool.query("SELECT source FROM games WHERE code='ssq'");
      expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
    } finally {
      await pool.end();
    }
  }, 60_000);

  it('后台采集控制页：games 表为空时自动补齐种子', async () => {
    const pool = getTestPool();
    await truncateAllTables(pool);
    const [before] = await pool.query('SELECT COUNT(*) AS n FROM games');
    expect(Number((before as Array<{ n: number }>)[0]!.n)).toBe(0);

    const { loadAdminGames } = await import('../../app/admin/(authed)/page');
    await loadAdminGames();

    const [after] = await pool.query('SELECT code, main_min, main_max FROM games ORDER BY code');
    expect(after).toHaveLength(8);
    const qxc = (after as Array<Record<string, unknown>>).find((g) => g.code === 'qxc')!;
    expect(qxc).toMatchObject({ main_min: 0, main_max: 9 });
  }, 60_000);
});
