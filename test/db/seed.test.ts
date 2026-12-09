import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { seedGames, seedSettings, seedDatabase } from '../../src/lib/db/seed';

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
});

describe('seedSettings', () => {
  it('空库 → 写入 8 个默认设置键', async () => {
    const pool = getTestPool();
    const count = await seedSettings(pool);
    expect(count).toBe(8);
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
});

describe('seedDatabase', () => {
  it('一次补齐彩种 + 设置', async () => {
    const r = await seedDatabase(getTestPool());
    expect(r.gamesInserted).toBe(8);
    expect(r.settingsInserted).toBe(8);
  }, 20_000);
});
