import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals,
  getLastTriggeredDate, markTriggeredToday, writeSetting,
} from '../../src/lib/settings';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'settings-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('settings 表与默认值', () => {
  it('空表 → getScheduleTime 返回默认 02:30', () => {
    expect(getScheduleTime(db)).toEqual({ fireAt: '02:30' });
  });

  it('空表 → getAlertsConfig 返回 enabled:false, webhookUrl:null', () => {
    expect(getAlertsConfig(db)).toEqual({ enabled: false, webhookUrl: null });
  });

  it('空表 → getPollIntervals 返回 logPollMs:250, heartbeatMs:15000', () => {
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('空表 → getLastTriggeredDate 返回 null', () => {
    expect(getLastTriggeredDate(db)).toBeNull();
  });

  it('settings 表确实存在且可写', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    expect(getScheduleTime(db)).toEqual({ fireAt: '03:15' });
  });
});

describe('writeSetting 与 parse 容错', () => {
  it('已存在的 key → 覆盖写', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    writeSetting(db, 'schedule', { fireAt: '04:00' });
    expect(getScheduleTime(db)).toEqual({ fireAt: '04:00' });
  });

  it('手动塞坏 JSON → getPollIntervals 返回默认值不抛', () => {
    db.prepare(`INSERT INTO settings(key, value) VALUES('poll', ?)`)
      .run('not-json-{');
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('手动塞合法 JSON 但值越界 → getPollIntervals 返回默认值不抛', () => {
    db.prepare(`INSERT INTO settings(key, value) VALUES('poll', ?)`)
      .run(JSON.stringify({ logPollMs: 1, heartbeatMs: -1 }));
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('markTriggeredToday 后 getLastTriggeredDate 返回 YYYY-MM-DD', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-12T05:00:00'));
    markTriggeredToday(db);
    vi.useRealTimers();
    expect(getLastTriggeredDate(db)).toBe('2026-08-12');
  });

  it('writeSetting 默认用 JSON.stringify 序列化', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    const row = db.prepare(`SELECT value FROM settings WHERE key='schedule'`).get() as { value: string };
    expect(JSON.parse(row.value)).toEqual({ fireAt: '03:15' });
  });
});