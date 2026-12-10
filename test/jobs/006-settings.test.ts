import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals,
  getLastTriggeredDate, markTriggeredToday, writeSetting,
} from '../../src/lib/settings';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('settings 表与默认值', () => {
  it('空表 → getScheduleTime 返回默认 22:00', async () => {
    const pool = getTestPool();
    expect(await getScheduleTime(pool)).toEqual({ fireAt: '22:00' });
  });

  it('空表 → getAlertsConfig 返回 enabled:false, webhookUrl:null', async () => {
    const pool = getTestPool();
    expect(await getAlertsConfig(pool)).toEqual({ enabled: false, webhookUrl: null });
  });

  it('空表 → getPollIntervals 返回 logPollMs:250, heartbeatMs:15000', async () => {
    const pool = getTestPool();
    expect(await getPollIntervals(pool)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('空表 → getLastTriggeredDate 返回 null', async () => {
    const pool = getTestPool();
    expect(await getLastTriggeredDate(pool)).toBeNull();
  });

  it('settings 表确实存在且可写', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'schedule', { fireAt: '03:15' });
    expect(await getScheduleTime(pool)).toEqual({ fireAt: '03:15' });
  });
});

describe('writeSetting 与 parse 容错', () => {
  it('已存在的 key → 覆盖写', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'schedule', { fireAt: '03:15' });
    await writeSetting(pool, 'schedule', { fireAt: '04:00' });
    expect(await getScheduleTime(pool)).toEqual({ fireAt: '04:00' });
  });

  it('手动塞坏 JSON → getPollIntervals 返回默认值不抛', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO settings(\`key\`, value) VALUES('poll', ?)`, ['not-json-{']);
    expect(await getPollIntervals(pool)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('手动塞合法 JSON 但值越界 → getPollIntervals 返回默认值不抛', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO settings(\`key\`, value) VALUES('poll', ?)`,
      [JSON.stringify({ logPollMs: 1, heartbeatMs: -1 })],
    );
    expect(await getPollIntervals(pool)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('markTriggeredToday 后 getLastTriggeredDate 返回 YYYY-MM-DD', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-12T05:00:00'));
    const pool = getTestPool();
    await markTriggeredToday(pool);
    vi.useRealTimers();
    expect(await getLastTriggeredDate(pool)).toBe('2026-08-12');
  });

  it('writeSetting 默认用 JSON.stringify 序列化', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'schedule', { fireAt: '03:15' });
    const [rows] = await pool.query(
      `SELECT value FROM settings WHERE \`key\`='schedule'`,
    ) as [Array<{ value: string }>, unknown];
    expect(JSON.parse(rows[0]!.value)).toEqual({ fireAt: '03:15' });
  });
});