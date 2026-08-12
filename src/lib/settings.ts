import type { Db } from './db/client';

export type SettingsKey = 'schedule' | 'alerts' | 'poll' | 'last_triggered_date';

export interface ScheduleConfig { fireAt: string }
export interface AlertsConfig { enabled: boolean; webhookUrl: string | null }
export interface PollConfig { logPollMs: number; heartbeatMs: number }

const DEFAULTS = {
  schedule: { fireAt: '02:30' },
  alerts: { enabled: false, webhookUrl: null },
  poll: { logPollMs: 250, heartbeatMs: 15_000 },
  last_triggered_date: null,
} as const;

export function readSetting<T>(
  db: Db, key: SettingsKey, fallback: T, parse: (raw: string) => T,
): T {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key=?`).get(key) as { value: string } | undefined;
    if (!row) return fallback;
    return parse(row.value);
  } catch {
    return fallback;
  }
}

export function writeSetting<T>(
  db: Db, key: SettingsKey, value: T,
  serialize: (v: T) => string = JSON.stringify,
): void {
  db.prepare(`
    INSERT INTO settings(key, value) VALUES(?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
  `).run(key, serialize(value));
}

function parseFireAt(raw: string): ScheduleConfig {
  const j = JSON.parse(raw) as ScheduleConfig;
  const m = j.fireAt.match(/^\d{2}:\d{2}$/);
  if (!m) throw new Error('bad format');
  const parts = j.fireAt.split(':').map(Number);
  const hh = parts[0]!;
  const mm = parts[1]!;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error('out of range');
  return j;
}

function parseAlerts(raw: string): AlertsConfig {
  const j = JSON.parse(raw) as AlertsConfig;
  if (typeof j.enabled !== 'boolean') throw new Error('enabled not bool');
  if (j.webhookUrl !== null && typeof j.webhookUrl !== 'string') throw new Error('bad url');
  return j;
}

function parsePoll(raw: string): PollConfig {
  const j = JSON.parse(raw) as PollConfig;
  if (typeof j.logPollMs !== 'number' || j.logPollMs < 50 || j.logPollMs > 60000) throw new Error('bad logPollMs');
  if (typeof j.heartbeatMs !== 'number' || j.heartbeatMs < 50 || j.heartbeatMs > 60000) throw new Error('bad heartbeatMs');
  return j;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getScheduleTime(db: Db): ScheduleConfig {
  return readSetting(db, 'schedule', DEFAULTS.schedule, parseFireAt);
}

export function getAlertsConfig(db: Db): AlertsConfig {
  return readSetting(db, 'alerts', DEFAULTS.alerts, parseAlerts);
}

export function getPollIntervals(db: Db): PollConfig {
  return readSetting(db, 'poll', DEFAULTS.poll, parsePoll);
}

export function getLastTriggeredDate(db: Db): string | null {
  return readSetting(db, 'last_triggered_date', null, (raw) => {
    const j = JSON.parse(raw);
    if (typeof j !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j)) throw new Error('bad date');
    return j;
  });
}

export function markTriggeredToday(db: Db): void {
  writeSetting(db, 'last_triggered_date', ymd(new Date()));
}