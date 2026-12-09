import '../_lib/mock-client.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import * as runner from '../../src/lib/train/runner';
import * as trainDb from '../../src/lib/train/db';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const ADMIN = { userId: 1, email: 'admin@x.com', role: 'admin' as const, createdAt: 1 };
const MEMBER = { userId: 2, email: 'member@x.com', role: 'member' as const, createdAt: 1 };

function trainJob(overrides: Partial<trainDb.TrainJob> = {}): trainDb.TrainJob {
  return {
    id: 1,
    jobUuid: 'job-1',
    gameCode: 'ssq',
    scope: 'single',
    status: 'running',
    triggerUserId: 1,
    startedAt: '2026-01-01 10:00:00',
    finishedAt: null,
    pid: 12345,
    logPath: 'data/raw/train/.log/job-1.log',
    exitCode: null,
    error: null,
    options: { epochs: 100 },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('startTrainAction', () => {
  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await startTrainAction('ssq')).toEqual({ ok: false, error: 'no_session' });
  });

  it('普通成员返回 forbidden', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(MEMBER);
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await startTrainAction('ssq')).toEqual({ ok: false, error: 'forbidden' });
  });

  it('未知彩种返回 unknown_game', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await startTrainAction('nope')).toEqual({ ok: false, error: 'unknown_game' });
  });

  it('非法 epochs 返回 invalid_epochs', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await startTrainAction('ssq', 0)).toEqual({ ok: false, error: 'invalid_epochs' });
  });

  it('同彩种已有任务时返回 job_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(runner, 'spawnTrain').mockRejectedValue(new runner.TrainRunningError('existing'));
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await startTrainAction('ssq')).toEqual({
      ok: false, error: 'job_running', existingJobUuid: 'existing',
    });
  });

  it('成功启动时传入管理员、轮数与 manual 标记', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const spawn = vi.spyOn(runner, 'spawnTrain').mockResolvedValue({
      jobUuid: 'new-job', pid: 42, logPath: '/x',
    });
    const { startTrainAction } = await import('../../app/admin/(authed)/train/actions');
    const result = await startTrainAction('ssq', 50);
    expect(result).toEqual({ ok: true, jobUuid: 'new-job' });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      gameCode: 'ssq',
      triggerUserId: 1,
      epochs: 50,
      trigger: 'manual',
    }));
  });
});

describe('cancelTrainAction', () => {
  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { cancelTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await cancelTrainAction('job-1')).toEqual({ ok: false, error: 'no_session' });
  });

  it('任务不存在返回 not_found', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(trainDb, 'getTrainJob').mockResolvedValue(null);
    const { cancelTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await cancelTrainAction('missing')).toEqual({ ok: false, error: 'not_found' });
  });

  it('已结束的任务返回 not_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(trainDb, 'getTrainJob').mockResolvedValue(trainJob({ status: 'done', finishedAt: '2026-01-01 10:10:00' }));
    const { cancelTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await cancelTrainAction('job-1')).toEqual({ ok: false, error: 'not_running' });
  });

  it('运行中的任务会杀进程并写取消状态', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(trainDb, 'getTrainJob').mockResolvedValue(trainJob());
    const kill = vi.spyOn(runner, 'cancelTrainByPid').mockReturnValue(true);
    const cancelRow = vi.spyOn(trainDb, 'cancelTrainJobRow').mockResolvedValue(true);
    const { cancelTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await cancelTrainAction('job-1')).toEqual({ ok: true });
    expect(kill).toHaveBeenCalledWith(12345);
    expect(cancelRow).toHaveBeenCalledWith('job-1', expect.any(String));
  });

  it('杀进程失败时不写取消状态', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(trainDb, 'getTrainJob').mockResolvedValue(trainJob());
    vi.spyOn(runner, 'cancelTrainByPid').mockReturnValue(false);
    const cancelRow = vi.spyOn(trainDb, 'cancelTrainJobRow').mockResolvedValue(true);
    const { cancelTrainAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await cancelTrainAction('job-1')).toEqual({ ok: false, error: 'kill_failed' });
    expect(cancelRow).not.toHaveBeenCalled();
  });
});
