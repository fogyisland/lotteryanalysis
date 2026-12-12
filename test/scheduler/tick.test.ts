import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { tick } from '../../src/lib/scheduler/tick';
import { writeSetting } from '../../src/lib/settings';
import * as runSched from '../../src/lib/scheduler/run-scheduled';
import * as alerts from '../../src/lib/scheduler/alerts';
import * as pidAlive from '../../src/lib/scheduler/pid-alive';
import {
  insertJob, listRunningJobs,
} from '../../src/lib/jobs/db';
import { insertTrainJob, listRunningTrainJobs } from '../../src/lib/train/db';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('还没配置数据库时', () => {
  it('安静跳过，不抛连接错误（/setup 填好连接前的常态）', async () => {
    const config = await import('../../src/lib/db/config');
    vi.spyOn(config, 'describeDbConfig').mockReturnValue({ source: 'missing', config: null });
    const collect = vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({
      jobUuids: [], skippedGames: [],
    });

    const r = await tick(new Date('2026-08-12T02:30:00'));
    // 一条计划都没触发，也没有异常 —— 服务照常可用，只是没有库可操作。
    expect(r.plansTriggered).toBe(0);
    expect(r.trainPlansTriggered).toBe(0);
    expect(r.scheduleTriggered).toBe(false);
    expect(collect).not.toHaveBeenCalled();
  });
});

describe('tick 调度分支', () => {
  it('未到点 → 不触发', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T01:00:00');
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    const r = await tick(now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + 今日未触发 → 触发 + markTriggeredToday', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: ['j1'], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    const r = await tick(now);
    expect(r.scheduleTriggered).toBe(true);
    expect(runSched.runScheduledCollect).toHaveBeenCalledOnce();
    const [rows] = await pool.query(
      `SELECT value FROM settings WHERE \`key\`='last_triggered_date'`,
    ) as [Array<{ value: string }>, unknown];
    expect(rows.length).toBe(1);
  });

  it('到点 + 今日已触发 → 不再触发', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    await writeSetting(pool, 'last_triggered_date', '2026-08-12');
    const r = await tick(now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + last_triggered_date 是昨天 → 触发', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    await writeSetting(pool, 'last_triggered_date', '2026-08-11');
    const r = await tick(now);
    expect(r.scheduleTriggered).toBe(true);
  });

  it('runScheduledCollect 抛错 → alert("schedule_failed") 不抛', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockRejectedValue(new Error('disk'));
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    await writeSetting(pool, 'schedule', { fireAt: '02:30' });
    const now = new Date('2026-08-12T02:30:30');
    await expect(tick(now)).resolves.toBeDefined();
    expect(alertSpy).toHaveBeenCalledWith(pool, expect.objectContaining({ event: 'schedule_failed' }));
  });

  it('非法 fireAt → skip 调度分支，不发 webhook', async () => {
    const pool = getTestPool();
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    await pool.query(`INSERT INTO settings(\`key\`, value) VALUES('schedule', ?)`, ['"bad"']);
    const now = new Date('2026-08-12T02:30:30');
    const r = await tick(now);
    expect(r.scheduleTriggered).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe('tick watchdog 分支', () => {
  it('无 running job → watchdogRecovered = 0', async () => {
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(now);
    expect(r.watchdogRecovered).toBe(0);
  });

  it('pid 已死 → 标 failed + alert("watchdog")', async () => {
    const pool = getTestPool();
    vi.spyOn(pidAlive, 'pidAlive').mockImplementation((pid) => pid !== 12345);
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    await insertJob({
      jobUuid: 'j-stuck', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 12345, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(now);
    expect(r.watchdogRecovered).toBe(1);
    const rows = await listRunningJobs();
    expect(rows.length).toBe(0);
    const [updated] = await pool.query(
      `SELECT status, error FROM jobs WHERE job_uuid='j-stuck'`,
    ) as [Array<{ status: string; error: string }>, unknown];
    expect(updated[0]!.status).toBe('failed');
    expect(updated[0]!.error).toMatch(/watchdog/);
    expect(alertSpy).toHaveBeenCalledWith(pool, expect.objectContaining({ event: 'watchdog' }));
  });

  it('pid 还活着 → 不动', async () => {
    const pool = getTestPool();
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    await insertJob({
      jobUuid: 'j-live', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 99, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(0);
    const rows = await listRunningJobs();
    expect(rows.length).toBe(1);
  });

  it('pid=null 的 running job → 视为死（fail-fast）', async () => {
    const pool = getTestPool();
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    await insertJob({
      jobUuid: 'j-no-pid', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: null, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(1);
  });
});

describe('训练任务的看门狗', () => {
  it('训练进程死了 → 回收那行，不再永远卡在 running', async () => {
    const pool = getTestPool();
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(false);
    await insertTrainJob({
      jobUuid: 't-dead', gameCode: 'ssq', scope: 'single',
      status: 'running', triggerUserId: null, pid: 4242,
      logPath: '/x', options: {},
    });

    const r = await tick(new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(1);
    const [rows] = await pool.query(
      `SELECT status, error FROM model_train_jobs WHERE job_uuid='t-dead'`,
    ) as [Array<{ status: string; error: string }>, unknown];
    expect(rows[0]!.status).toBe('failed');
    expect(rows[0]!.error).toMatch(/watchdog/);
  });

  it('训练进程还活着 → 不动', async () => {
    const pool = getTestPool();
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    await insertTrainJob({
      jobUuid: 't-live', gameCode: 'ssq', scope: 'single',
      status: 'running', triggerUserId: null, pid: 99,
      logPath: '/x', options: {},
    });

    const r = await tick(new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(0);
    const rows = await listRunningTrainJobs();
    expect(rows).toHaveLength(1);
  });
});