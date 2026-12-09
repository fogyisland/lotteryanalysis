import '../_lib/mock-client.js';
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import * as runner from '../../src/lib/jobs/runner';
import * as rollbackLib from '../../src/lib/jobs/rollback';

const VALID_SESSION = { userId: 1, email: 'a@b.c', role: 'admin' as const, createdAt: 1 };

describe('triggerCollectAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('未登录时全量模式同样返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq', 'full');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('未注册 gameCode 返回 unknown_game', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runner, 'spawnCollect').mockResolvedValue({ jobUuid: 'j', batchId: 'b', pid: 1, logPath: '/x' });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('not-a-game');
    expect(r).toEqual({ ok: false, error: 'unknown_game' });
  });

  it('默认按最近 N 期触发（full: false）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const spawn = vi.spyOn(runner, 'spawnCollect').mockResolvedValue({
      jobUuid: 'new-uuid', batchId: 'b', pid: 99, logPath: '/x',
    });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    await triggerCollectAction('ssq');
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      gameCode: 'ssq',
      full: false,
    }));
  });

  it('full 模式向 spawnCollect 传 full: true', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const spawn = vi.spyOn(runner, 'spawnCollect').mockResolvedValue({
      jobUuid: 'new-uuid', batchId: 'b', pid: 99, logPath: '/x',
    });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq', 'full');
    expect(r).toEqual({ ok: true, jobUuid: 'new-uuid' });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      gameCode: 'ssq',
      full: true,
    }));
  });

  it('并发 running 返回 job_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runner, 'spawnCollect').mockRejectedValue(
      new runner.JobRunningError('existing-uuid'),
    );
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: false, error: 'job_running', existingJobUuid: 'existing-uuid' });
  });

  it('成功返回 ok + jobUuid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runner, 'spawnCollect').mockResolvedValue({ jobUuid: 'new-uuid', batchId: 'b', pid: 99, logPath: '/x' });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: true, jobUuid: 'new-uuid' });
  });
});

describe('triggerCollectAllAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { triggerCollectAllAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAllAction();
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('成功返回所有 source 的 jobUuid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runner, 'spawnCollect').mockResolvedValue({ jobUuid: 'u', batchId: 'b', pid: 1, logPath: '/x' });
    const { triggerCollectAllAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAllAction();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Array.isArray(r.jobUuids)).toBe(true);
      expect(r.jobUuids.length).toBeGreaterThan(0);
      expect(r.jobUuids.every(u => typeof u === 'string')).toBe(true);
    }
  });

  it('全量模式对每个彩种都传 full: true', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const spawn = vi.spyOn(runner, 'spawnCollect').mockResolvedValue({
      jobUuid: 'u', batchId: 'b', pid: 1, logPath: '/x',
    });
    const { triggerCollectAllAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAllAction('full');
    expect(r.ok).toBe(true);
    expect(spawn.mock.calls.length).toBeGreaterThan(0);
    for (const [opts] of spawn.mock.calls) {
      expect(opts).toMatchObject({ full: true });
    }
  });

  it('某 game 并发 running 跳过，不 abort 整批', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    let callIdx = 0;
    vi.spyOn(runner, 'spawnCollect').mockImplementation(async () => {
      callIdx++;
      if (callIdx === 1) throw new runner.JobRunningError('existing');
      return { jobUuid: `u${callIdx}`, batchId: 'b', pid: callIdx, logPath: '/x' };
    });
    const { triggerCollectAllAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAllAction();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.jobUuids.length).toBeGreaterThan(0);
      expect(r.jobUuids).not.toContain('existing');
    }
  });
});

describe('cancelJobAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('j');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('job 不存在返回 not_found', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockResolvedValue(null);
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('no-such');
    expect(r).toEqual({ ok: false, error: 'not_found' });
  });

  it('job 不在 running 返回 not_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockResolvedValue({
      id: 1, jobUuid: 'j', gameCode: 'ssq', scope: 'single', batchId: 'b',
      status: 'done', triggerUserId: 1, startedAt: 'x', finishedAt: 'y',
      pid: 1, logPath: '/x', exitCode: 0, error: null, options: {},
    });
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('j');
    expect(r).toEqual({ ok: false, error: 'not_running' });
  });

  it('running job 调 cancelByPid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockResolvedValue({
      id: 1, jobUuid: 'j', gameCode: 'ssq', scope: 'single', batchId: 'b',
      status: 'running', triggerUserId: 1, startedAt: 'x', finishedAt: null,
      pid: 12345, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const kill = vi.spyOn(runner, 'cancelByPid').mockReturnValue(true);
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('j');
    expect(kill).toHaveBeenCalledWith(12345);
    expect(r.ok).toBe(true);
  });
});

describe('rollbackJobAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { rollbackJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await rollbackJobAction('j');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('未知 job 返回 unknown_job', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(rollbackLib, 'rollbackJob').mockRejectedValue(
      new rollbackLib.UnknownJobError('x'),
    );
    const { rollbackJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await rollbackJobAction('x');
    expect(r).toEqual({ ok: false, error: 'unknown_job' });
  });

  it('成功返回 deletedDraws', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(rollbackLib, 'rollbackJob').mockResolvedValue({ deletedDraws: 42 });
    const { rollbackJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await rollbackJobAction('j');
    expect(r).toEqual({ ok: true, deletedDraws: 42 });
  });
});