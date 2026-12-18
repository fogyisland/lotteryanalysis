import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  seedGames,
  seedSettings,
  seedDatabase,
  seedTrainPlans,
  normalizeGameSources,
} from '../../src/lib/db/seed';
import { writeSetting } from '../../src/lib/settings';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('seedGames', () => {
  it('空库 → 插入 8 个彩种', async () => {
    const pool = getTestPool();
    const count = await seedGames(pool);
    expect(count).toBe(8);
    const [rows] = await pool.query('SELECT code FROM games');
    expect(rows).toHaveLength(8);
  });

  it('重复调用 → 幂等，不重复插入', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    const second = await seedGames(pool);
    expect(second).toBe(0);
    const [rows] = await pool.query('SELECT code FROM games');
    expect(rows).toHaveLength(8);
  });

  it('不覆盖已有彩种的 source（采集后的真实值）', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    await pool.query("UPDATE games SET source = 'zhcw,cwl' WHERE code = 'ssq'");
    await seedGames(pool);
    const [rows] = await pool.query("SELECT source FROM games WHERE code = 'ssq'");
    expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
  });

  it('写入彩种玩法元数据（机构 / 号码范围 / 特别号 / 规则区间）', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    const [rows] = await pool.query(
      `SELECT name, category, main_count, main_min, main_max, has_special,
              special_min, special_max, special_count, special_label, rule_ranges
         FROM games WHERE code = 'qxc'`,
    );
    const row = (rows as Array<Record<string, unknown>>)[0]!;
    expect(row.name).toBe('七星彩');
    expect(row.category).toBe('体彩');
    expect(row.main_count).toBe(6);
    expect(row.main_min).toBe(0);
    expect(row.main_max).toBe(9);
    expect(row.has_special).toBe(1);
    expect(row.special_min).toBe(0);
    expect(row.special_max).toBe(14);
    expect(row.special_count).toBe(1);
    expect(row.special_label).toBe('特别号');
    expect(JSON.parse(String(row.rule_ranges))).toEqual({ sumRange: [14, 40], span: [4, 9] });
  });

  it('刷新玩法元数据，但保留采集得到的 source', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    await pool.query(
      `UPDATE games SET source='cwl', main_max=99, category='错误机构' WHERE code='ssq'`,
    );
    await seedGames(pool);
    const [rows] = await pool.query(
      `SELECT source, main_max, category FROM games WHERE code='ssq'`,
    );
    const row = (rows as Array<Record<string, unknown>>)[0]!;
    expect(row.source).toBe('cwl');
    expect(row.main_max).toBe(33);
    expect(row.category).toBe('福彩');
  });

  it('新插入的彩种带目录里的数据源列表', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    const [rows] = await pool.query(`SELECT source FROM games WHERE code='ssq'`);
    expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
  });
});

describe('normalizeGameSources', () => {
  it('去掉历史遗留的重复拼接，保留首次出现顺序', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO games (code, name, source) VALUES ('ssq','双色球','zhcw,cwl,zhcw,cwl')`,
    );
    const fixed = await normalizeGameSources(pool);
    expect(fixed).toBe(1);
    const [rows] = await pool.query(`SELECT source FROM games WHERE code='ssq'`);
    expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
  });

  it('已经是规范值时不动它', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO games (code, name, source) VALUES ('ssq','双色球','zhcw,cwl')`,
    );
    expect(await normalizeGameSources(pool)).toBe(0);
  });
});

describe('seedSettings', () => {
  it('空库 → 写入 12 个默认设置键', async () => {
    const pool = getTestPool();
    const count = await seedSettings(pool);
    expect(count).toBe(12);
    const [rows] = await pool.query('SELECT `key` FROM settings');
    const keys = (rows as Array<{ key: string }>).map((r) => r.key);
    expect(keys).toContain('schedule');
    expect(keys).toContain('alerts');
    expect(keys).toContain('poll');
    expect(keys).toContain('notify');
    expect(keys).toContain('smtp');
    expect(keys).toContain('collect');
    expect(keys).toContain('retention');
    expect(keys).toContain('backup');
    expect(keys).toContain('cpu');
    expect(keys).toContain('proxy');
    expect(keys).toContain('train');
    expect(keys).not.toContain('last_triggered_date');
    expect(keys).not.toContain('last_backup_date');
  }, 20_000);

  it('重复调用 → 幂等', async () => {
    const pool = getTestPool();
    await seedSettings(pool);
    expect(await seedSettings(pool)).toBe(0);
  });

  it('不覆盖用户改过的设置', async () => {
    const pool = getTestPool();
    await seedSettings(pool);
    await pool.query('UPDATE settings SET value = ? WHERE `key` = ?', [JSON.stringify({ fireAt: '04:45' }), 'schedule']);
    await seedSettings(pool);
    const [rows] = await pool.query("SELECT value FROM settings WHERE `key` = 'schedule'");
    expect(JSON.parse((rows as Array<{ value: string }>)[0]!.value)).toEqual({ fireAt: '04:45' });
  });

  it('补齐后来新增的设置键，且不动已有键', async () => {
    const pool = getTestPool();
    // 模拟「代码新增了 collect 配置，但这个库是在那之前初始化的」
    await pool.query(
      `INSERT INTO settings(\`key\`, value) VALUES ('collect', '{"recentDraws":99}')`,
    );
    const inserted = await seedSettings(pool);
    expect(inserted).toBe(11); // 12 个默认键里 collect 已存在
    const [rows] = await pool.query("SELECT value FROM settings WHERE `key` = 'collect'");
    expect(JSON.parse((rows as Array<{ value: string }>)[0]!.value)).toEqual({ recentDraws: 99 });
  });
});

describe('seedDatabase', () => {
  it('一次补齐彩种 + 设置 + 采集计划', async () => {
    const r = await seedDatabase(getTestPool());
    expect(r.gamesInserted).toBe(8);
    expect(r.settingsInserted).toBe(12);
    // 两条采集计划：daily（当天首次抓取）+ verify（复采校验）
    expect(r.plansInserted).toBe(2);
    expect(r.sourcesNormalized).toBe(0);
  }, 20_000);

  it('重复执行不会重复插入', async () => {
    const pool = getTestPool();
    await seedDatabase(pool);
    const second = await seedDatabase(pool);
    expect(second.gamesInserted).toBe(0);
    expect(second.settingsInserted).toBe(0);
    expect(second.plansInserted).toBe(0);
  }, 20_000);

  it('默认采集计划排在开奖之后（daily 22:00 + verify 23:30）', async () => {
    const pool = getTestPool();
    await seedDatabase(pool);
    const [rows] = await pool.query(
      `SELECT code, fire_at FROM collect_plans ORDER BY code`,
    );
    const plans = Object.fromEntries(
      (rows as Array<{ code: string; fire_at: string }>).map((r) => [r.code, r.fire_at]),
    );
    // 各彩种 21:15–21:30 开奖 —— 早先的 02:30 意味着「凌晨两点抓当天数据」，
    // 那时所有彩种都还没开奖，任务必然落进 no_data。
    expect(plans.daily).toBe('22:00');
    // 复采校验：所有彩种都过了宽限期 30 分钟，还缺数据就是真的坏了 → 告警
    expect(plans.verify).toBe('23:30');
  }, 20_000);
});

describe('训练计划预设', () => {
  it('「完整重训」默认停用（一次要跑 4–13 小时，不能一装好就自动开跑）', async () => {
    const pool = getTestPool();
    await seedTrainPlans(pool);

    const [rows] = await pool.query(
      `SELECT code, enabled, epochs FROM train_plans ORDER BY code`,
    );
    const plans = rows as Array<{ code: string; enabled: number; epochs: number }>;
    const byCode = new Map(plans.map((p) => [p.code, p]));

    expect(byCode.get('full')?.enabled).toBe(0);
    // 「日常训练」保留启用（每周一，约 3.8 小时，作为日常维护的默认值）
    expect(byCode.get('daily')?.enabled).toBe(1);
    // 「快速验证」没有触发时刻，本来就永不自动跑
    expect(byCode.get('quick')?.enabled).toBe(1);
  });
});

describe('旧默认值迁移', () => {
  it('仍然等于旧默认值的行会被升级到当前默认值', async () => {
    const pool = getTestPool();
    // 模拟一个老库：采集时间还是旧的 02:30，训练计划还没有周计划
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    await pool.query(
      `INSERT INTO collect_plans (code, name, enabled, fire_at, mode, recent_draws, games)
       VALUES ('daily', '每日开奖抓取', 1, '02:30', 'recent', 3, '[]')`,
    );
    await pool.query(
      `INSERT INTO train_plans (code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days)
       VALUES ('daily', '日常训练', 1, 30, 32, 'single', '[]', '', NULL)`,
    );

    await seedDatabase(pool);

    const [plans] = await pool.query(
      `SELECT code, fire_at FROM collect_plans WHERE code = 'daily'`,
    );
    expect((plans as Array<{ fire_at: string }>)[0]!.fire_at).toBe('22:00');

    const [settings] = await pool.query(
      `SELECT value FROM settings WHERE \`key\` = 'schedule'`,
    );
    expect(JSON.parse((settings as Array<{ value: string }>)[0]!.value)).toEqual({ fireAt: '22:00' });

    // 训练计划补上周计划
    const [train] = await pool.query(
      `SELECT fire_at, fire_days FROM train_plans WHERE code = 'daily'`,
    );
    const row = (train as Array<{ fire_at: string; fire_days: string | null }>)[0]!;
    expect(row.fire_at).toBe('03:00');
    expect(JSON.parse(row.fire_days ?? '[]')).toEqual([1]);
  }, 20_000);

  it('用户改过的值不会被默认值冲掉', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'schedule', { fireAt: '20:00' });
    await pool.query(
      `INSERT INTO collect_plans (code, name, enabled, fire_at, mode, recent_draws, games)
       VALUES ('daily', '我自己改的', 1, '20:00', 'full', 9, '["ssq"]')`,
    );
    // 训练计划：用户改过轮数 → 不该被周计划迁移碰到
    await pool.query(
      `INSERT INTO train_plans (code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days)
       VALUES ('daily', '我自己改的', 1, 55, 32, 'single', '[]', '', NULL)`,
    );

    await seedDatabase(pool);

    const [plans] = await pool.query(
      `SELECT fire_at, mode FROM collect_plans WHERE code = 'daily'`,
    );
    expect((plans as Array<{ fire_at: string; mode: string }>)[0]).toMatchObject({
      fire_at: '20:00',
      mode: 'full',
    });

    const [settings] = await pool.query(
      `SELECT value FROM settings WHERE \`key\` = 'schedule'`,
    );
    expect(JSON.parse((settings as Array<{ value: string }>)[0]!.value)).toEqual({ fireAt: '20:00' });

    const [train] = await pool.query(
      `SELECT fire_at, fire_days FROM train_plans WHERE code = 'daily'`,
    );
    expect((train as Array<{ fire_at: string }>)[0]!.fire_at).toBe('');
  }, 20_000);
});
