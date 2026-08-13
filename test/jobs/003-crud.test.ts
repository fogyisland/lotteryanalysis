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
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  async function setup() {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    return pool;
  }

  function baseJob(overrides: Partial<Parameters<typeof insertJob>[1]> = {}) {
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
    const inserted = await insertJob(pool, baseJob());
    expect(inserted.id).toBeGreaterThan(0);
    expect((inserted.startedAt as unknown instanceof Date ? (inserted.startedAt as unknown as Date).toISOString() : String(inserted.startedAt))).toMatch(/^\d{4}-\d{2}-\d{2}/);
    const fetched = (await getJob(pool, 'job-1'))!;
    expect(fetched.gameCode).toBe('ssq');
    expect(fetched.scope).toBe('single');
    expect(fetched.status).toBe('pending');
  });

  it('insertJob 重复 jobUuid 抛错', async () => {
    const pool = await setup();
    await insertJob(pool, baseJob());
    await expect(insertJob(pool, baseJob())).rejects.toThrow();
  });

  it('updateJobStatus 部分字段更新', async () => {
    const pool = await setup();
    await insertJob(pool, baseJob());
    await updateJobStatus(pool, 'job-1', {
      status: 'running', pid: 12345, finishedAt: null, exitCode: null, error: null,
    });
    const fetched = (await getJob(pool, 'job-1'))!;
    expect(fetched.status).toBe('running');
    expect(fetched.pid).toBe(12345);

    // mysql2 默认把 DATETIME 列读成 Date 对象，session time_zone='SYSTEM'
    // （CST +8）让 '2026-08-12 10:00:00' 实际是 UTC 02:00:00，read 时又按
    // CST 解释为 10:00:00 + 8h。断言 ISO 等价即可，不依赖具体时区表现。
    await updateJobStatus(pool, 'job-1', {
      status: 'done', finishedAt: '2026-08-12 10:00:00', exitCode: 0, error: null, pid: null,
    });
    const fetched2 = (await getJob(pool, 'job-1'))!;
    expect(fetched2.status).toBe('done');
    // mysql2 给 DATETIME 返回 Date 对象；toISOString 等价 ISO8601 UTC 字符串。
    const finishedStr = (fetched2.finishedAt as unknown) instanceof Date
      ? (fetched2.finishedAt as unknown as Date).toISOString()
      : String(fetched2.finishedAt);
    expect(finishedStr).toMatch(/^(2026-08-12T02:00:00|2026-08-12T10:00:00)/);
    expect(fetched2.exitCode).toBe(0);
  });

  it('findRunningJobForGame 命中 / 不命中', async () => {
    const pool = await setup();
    expect(await findRunningJobForGame(pool, 'ssq')).toBeNull();
    await insertJob(pool, baseJob({ jobUuid: 'job-a', status: 'running' }));
    await insertJob(pool, baseJob({ jobUuid: 'job-b', status: 'done' }));
    expect((await findRunningJobForGame(pool, 'ssq'))?.jobUuid).toBe('job-a');
    expect(await findRunningJobForGame(pool, 'dlt')).toBeNull();
  });

  it('listRecentJobs 按 started_at DESC limit', async () => {
    const pool = await setup();
    await insertJob(pool, baseJob({ jobUuid: 'job-1', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 09:00:00' WHERE job_uuid='job-1'`);
    await insertJob(pool, baseJob({ jobUuid: 'job-2', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 10:00:00' WHERE job_uuid='job-2'`);
    await insertJob(pool, baseJob({ jobUuid: 'job-3', status: 'done' }));
    await pool.query(`UPDATE jobs SET started_at='2026-08-12 11:00:00' WHERE job_uuid='job-3'`);

    const list = await listRecentJobs(pool, 2);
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
    await upsertDraws(pool, [draw, { ...draw, issue: '2026002' }, { ...draw, issue: '2026003' }], 'b1');
    await upsertDraws(pool, [{ ...draw, issue: '2026004' }], 'b2');
    expect(await getJobDrawCount(pool, 'b1', 'ssq')).toBe(3);
    expect(await getJobDrawCount(pool, 'b2', 'ssq')).toBe(1);
    expect(await getJobDrawCount(pool, 'b-unknown', 'ssq')).toBe(0);
  });
});