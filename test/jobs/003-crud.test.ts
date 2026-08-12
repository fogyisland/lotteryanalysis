import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '../../src/lib/db/client.js';
import type { Db } from '../../src/lib/db/client.js';
import {
  insertJob, updateJobStatus, getJob,
  findRunningJobForGame, listRecentJobs, getJobDrawCount,
} from '../../src/lib/jobs/db.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../../src/lib/sources/types.js';

describe('jobs CRUD', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  function setup() {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    return db;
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

  it('insertJob + getJob 往返字段一致', () => {
    const db = setup();
    const inserted = insertJob(db, baseJob());
    expect(inserted.id).toBeGreaterThan(0);
    expect(inserted.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    const fetched = getJob(db, 'job-1');
    expect(fetched).not.toBeNull();
    expect(fetched!.gameCode).toBe('ssq');
    expect(fetched!.scope).toBe('single');
    expect(fetched!.status).toBe('pending');
  });

  it('insertJob 重复 jobUuid 抛错', () => {
    const db = setup();
    insertJob(db, baseJob());
    expect(() => insertJob(db, baseJob())).toThrow();
  });

  it('updateJobStatus 部分字段更新', () => {
    const db = setup();
    insertJob(db, baseJob());
    updateJobStatus(db, 'job-1', {
      status: 'running', pid: 12345, finishedAt: null, exitCode: null, error: null,
    });
    const fetched = getJob(db, 'job-1')!;
    expect(fetched.status).toBe('running');
    expect(fetched.pid).toBe(12345);

    updateJobStatus(db, 'job-1', {
      status: 'done', finishedAt: '2026-08-12T10:00:00Z', exitCode: 0, error: null, pid: null,
    });
    const fetched2 = getJob(db, 'job-1')!;
    expect(fetched2.status).toBe('done');
    expect(fetched2.finishedAt).toBe('2026-08-12T10:00:00Z');
    expect(fetched2.exitCode).toBe(0);
  });

  it('findRunningJobForGame 命中 / 不命中', () => {
    const db = setup();
    expect(findRunningJobForGame(db, 'ssq')).toBeNull();
    insertJob(db, baseJob({ jobUuid: 'job-a', status: 'running' }));
    insertJob(db, baseJob({ jobUuid: 'job-b', status: 'done' }));
    expect(findRunningJobForGame(db, 'ssq')?.jobUuid).toBe('job-a');
    expect(findRunningJobForGame(db, 'dlt')).toBeNull();
  });

  it('listRecentJobs 按 started_at DESC limit', () => {
    const db = setup();
    insertJob(db, baseJob({ jobUuid: 'job-1', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T09:00:00Z' WHERE job_uuid='job-1'`).run();
    insertJob(db, baseJob({ jobUuid: 'job-2', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T10:00:00Z' WHERE job_uuid='job-2'`).run();
    insertJob(db, baseJob({ jobUuid: 'job-3', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T11:00:00Z' WHERE job_uuid='job-3'`).run();

    const list = listRecentJobs(db, 2);
    expect(list.map(j => j.jobUuid)).toEqual(['job-3', 'job-2']);
  });

  it('getJobDrawCount 数 batch_id 命中的行', () => {
    const db = setup();
    const draw: NormalizedDraw = {
      gameCode: 'ssq', issue: '2026001', drawDate: '2026-01-01',
      numbersMain: ['01'], numbersSpecial: ['02'],
      salesAmount: null, poolAmount: null,
      prizeTiers: [], winnerRegions: [], sourceRef: null,
    };
    upsertDraws(db, [draw, { ...draw, issue: '2026002' }, { ...draw, issue: '2026003' }], 'b1');
    upsertDraws(db, [{ ...draw, issue: '2026004' }], 'b2');
    expect(getJobDrawCount(db, 'b1', 'ssq')).toBe(3);
    expect(getJobDrawCount(db, 'b2', 'ssq')).toBe(1);
    expect(getJobDrawCount(db, 'b-unknown', 'ssq')).toBe(0);
  });
});