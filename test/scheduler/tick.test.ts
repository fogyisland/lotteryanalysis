import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { tick } from '../../src/lib/scheduler/tick';
import { writeSetting } from '../../src/lib/settings';
import * as runSched from '../../src/lib/scheduler/run-scheduled';
import * as alerts from '../../src/lib/scheduler/alerts';
import * as pidAlive from '../../src/lib/scheduler/pid-alive';
import {
  insertJob, listRunningJobs,
} from '../../src/lib/jobs/db';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'tick-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('tick 调度分支', () => {
  it('未到点 → 不触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T01:00:00');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + 今日未触发 → 触发 + markTriggeredToday', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: ['j1'], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(true);
    expect(runSched.runScheduledCollect).toHaveBeenCalledOnce();
    const rows = db.prepare(`SELECT value FROM settings WHERE key='last_triggered_date'`).all() as { value: string }[];
    expect(rows.length).toBe(1);
  });

  it('到点 + 今日已触发 → 不再触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    writeSetting(db, 'last_triggered_date', '2026-08-12');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + last_triggered_date 是昨天 → 触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    writeSetting(db, 'last_triggered_date', '2026-08-11');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(true);
  });

  it('runScheduledCollect 抛错 → alert("schedule_failed") 不抛', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockRejectedValue(new Error('disk'));
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const now = new Date('2026-08-12T02:30:30');
    await expect(tick(db, now)).resolves.toBeDefined();
    expect(alertSpy).toHaveBeenCalledWith(db, expect.objectContaining({ event: 'schedule_failed' }));
  });

  it('非法 fireAt → skip 调度分支，不发 webhook', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    db.prepare(`INSERT INTO settings(key, value) VALUES('schedule', ?)`).run('"bad"');
    const now = new Date('2026-08-12T02:30:30');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe('tick watchdog 分支', () => {
  it('无 running job → watchdogRecovered = 0', async () => {
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(db, now);
    expect(r.watchdogRecovered).toBe(0);
  });

  it('pid 已死 → 标 failed + alert("watchdog")', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockImplementation((pid) => pid !== 12345);
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    insertJob(db, {
      jobUuid: 'j-stuck', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 12345, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(db, now);
    expect(r.watchdogRecovered).toBe(1);
    const rows = listRunningJobs(db);
    expect(rows.length).toBe(0);
    const updated = db.prepare(`SELECT status, error FROM jobs WHERE job_uuid='j-stuck'`).get() as { status: string; error: string };
    expect(updated.status).toBe('failed');
    expect(updated.error).toMatch(/watchdog/);
    expect(alertSpy).toHaveBeenCalledWith(db, expect.objectContaining({ event: 'watchdog' }));
  });

  it('pid 还活着 → 不动', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    insertJob(db, {
      jobUuid: 'j-live', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 99, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(db, new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(0);
    const rows = listRunningJobs(db);
    expect(rows.length).toBe(1);
  });

  it('pid=null 的 running job → 视为死（fail-fast）', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    insertJob(db, {
      jobUuid: 'j-no-pid', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: null, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(db, new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(1);
  });
});