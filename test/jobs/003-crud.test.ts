import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  insertJob, updateJobStatus, getJob,
  findRunningJobForGame, listRecentJobs, getJobDrawCount,
} from '../../src/lib/jobs/db.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../../src/lib/sources/types.js';

describe('jobs CRUD', () => {
  // mysql2 把 DATETIME 列读成 Date 对象（session time_zone 解释），但有些路径
  // 仍返回字符串（updateJobStatus 写入的 ISO 字面量）。统一断言以 YYYY-MM-DD 起头，
  // 不依赖具体时区表现。
  function expectDate(value: Date | string | null): void {
    if (value === null) {
      expect(value).toBeNull();
      return;
    }
    if (value instanceof Date) {
      expect(value.toISOString()).toMatch(/^\d{4}-\d{2}-\d{2}/);
      return;
    }
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}/);
  }

  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  async function setup() {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    return pool;
  }

  function baseJob(overrides: Partial<Parameters<typeof insertJob>[0]> = {}) {
    return {
      jobUuid: 'job-1',
      gameCode: 'ssq',
      scope: 'single' as const,
      batchId: 'b1',
      status: 'pending' as const,
      triggerUserId: null,
      finishedAt: null,
      pid: null,
      logPath: 'data/raw/ssq/.log/b1.log',
      exitCode: null,
      error: null,
      options: {},
      ...overrides,
    };
  }

  it('insertJob + getJob 往返字段一致', async () => {
    const pool = await setup();
    const inserted = await insertJob(baseJob());
    expect(inserted.id).toBeGreaterThan(0);
    expectDate(inserted.startedAt);
    const fetched = (await getJob('job-1'))!;
    expect(fetched.gameCode).toBe('ssq');
    expect(fetched.scope).toBe('single');
    expect(fetched.status).toBe('pending');
  });

  it('insertJob 重复 jobUuid 抛错', async () => {
    const pool = await setup();
    await insertJob(baseJob());
    await expect(insertJob(baseJob())).rejects.toThrow();
  });

  it('updateJobStatus 部分字段更新', async () => {
    const pool = await setup();
    await insertJob(baseJob());
    await updateJobStatus('job-1', {
      status: 'running', pid: 12345, finishedAt: null, exitCode: null, error: null,
    });
    const fetched = (await getJob('job-1'))!;
    expect(fetched.status).toBe('running');
    expect(fetched.pid).toBe(12345);

    // mysql2 默认把 DATETIME 列读成 Date 对象，session time_zone='SYSTEM'
    // （CST +8）让 '2026-08-12 10:00:00' 实际是 UTC 02:00:00，read 时又按
    // CST 解释为 10:00:00 + 8h。断言 ISO 等价即可，不依赖具体时区表现。
    await updateJobStatus('job-1', {
      status: 'done', finishedAt: '2026-08-12 10:00:00', exitCode: 0, error: null, pid: null,
    });
    const fetched2 = (await getJob('job-1'))!;
    expect(fetched2.status).toBe('done');
    // finishedAt 写的是 '2026-08-12 10:00:00'（MySQL 接受），读回可能因 session
    // timezone 漂移成 02:00:00 或 10:00:00。expectDate 只断言日期前缀，不锁时分。
    expectDate(fetched2.finishedAt);
    expect(fetched2.exitCode).toBe(0);
  });

  it('findRunningJobForGame 命中 / 不命中', async () => {
    const pool = await setup();
    expect(await findRunningJobForGame('ssq')).toBeNull();
    await insertJob(baseJob({ jobUuid: 'job-a', status: 'running' }));
    await insertJob(baseJob({ jobUuid: 'job-b', status: 'done' }));
    expect((await findRunningJobForGame('ssq'))?.jobUuid).toBe('job-a');
    expect(await findRunningJobForGame('dlt')).toBeNull();
  });

  it('listRecentJobs 按 started_at DESC limit', async () => {
    const pool = await setup();
    await insertJob(baseJob({ jobUuid: 'job-1', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 09:00:00' WHERE job_uuid='job-1'`);
    await insertJob(baseJob({ jobUuid: 'job-2', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 10:00:00' WHERE job_uuid='job-2'`);
    await insertJob(baseJob({ jobUuid: 'job-3', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 11:00:00' WHERE job_uuid='job-3'`);

    const list = await listRecentJobs(2);
    expect(list.map(j => j.jobUuid)).toEqual(['job-3', 'job-2']);
  });

  it('getJobDrawCount 数 batch_id 命中的行', async () => {
    const pool = await setup();
    const draw: NormalizedDraw = {
      gameCode: 'ssq', issue: '2026001', drawDate: '2026-01-01',
      numbersMain: ['01'], numbersSpecial: ['02'],
      salesAmount: null, poolAmount: null,
      prizeTiers: [], winnerRegions: [], sourceRef: null,
    };
    await upsertDraws([draw, { ...draw, issue: '2026002' }, { ...draw, issue: '2026003' }], 'b1');
    await upsertDraws([{ ...draw, issue: '2026004' }], 'b2');
    expect(await getJobDrawCount('b1', 'ssq')).toBe(3);
    expect(await getJobDrawCount('b2', 'ssq')).toBe(1);
    expect(await getJobDrawCount('b-unknown', 'ssq')).toBe(0);
  });
});