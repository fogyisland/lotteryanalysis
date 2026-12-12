import '../_lib/mock-client.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import * as runner from '../../src/lib/train/runner';
import * as trainDb from '../../src/lib/train/db';
import * as plans from '../../src/lib/train/plans';
import * as auditMod from '../../src/lib/audit';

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
    finalLoss: null,
    artifactVersion: null,
    dataSnapshot: null,
    trainDraws: null,
    planCode: null,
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

describe('saveTrainPlanAction（预设编辑）', () => {
  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      games: [], fireAt: '03:00', fireDays: [1],
    })).toEqual({ ok: false, error: 'no_session' });
  });

  it('普通成员返回 forbidden', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(MEMBER);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      games: [], fireAt: '03:00', fireDays: [1],
    })).toEqual({ ok: false, error: 'forbidden' });
  });

  it('轮数越界返回 invalid_epochs', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 0, batchSize: 32,
      games: [], fireAt: '03:00', fireDays: [1],
    })).toEqual({ ok: false, error: 'invalid_epochs' });
    expect(await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 501, batchSize: 32,
      games: [], fireAt: '03:00', fireDays: [1],
    })).toEqual({ ok: false, error: 'invalid_epochs' });
  });

  it('触发时刻格式非法返回 invalid_params', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      games: [], fireAt: '25:00', fireDays: [1],
    })).toEqual({ ok: false, error: 'invalid_params' });
  });

  it('名称或代码为空返回 invalid_params', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await saveTrainPlanAction({
      code: '', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      games: [], fireAt: '', fireDays: null,
    })).toEqual({ ok: false, error: 'invalid_params' });
  });

  it('合法输入 → 落库并写审计', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const upsert = vi.spyOn(plans, 'upsertTrainPlan').mockResolvedValue(undefined);
    const audit = vi.spyOn(auditMod, 'writeAudit').mockResolvedValue(undefined);
    const { saveTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    const result = await saveTrainPlanAction({
      code: 'daily', name: '日常训练', enabled: true, epochs: 45, batchSize: 64,
      games: ['ssq'], fireAt: '04:30', fireDays: [2, 4],
    });
    expect(result).toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      code: 'daily',
      epochs: 45,
      batchSize: 64,
      games: ['ssq'],
      fireAt: '04:30',
      fireDays: [2, 4],
    }));
    expect(audit).toHaveBeenCalled();
  });
});

describe('toggleTrainPlanAction', () => {
  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { toggleTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await toggleTrainPlanAction('daily', true)).toEqual({ ok: false, error: 'no_session' });
  });

  it('预设不存在返回 unknown_plan', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(plans, 'getTrainPlan').mockResolvedValue(null);
    const { toggleTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await toggleTrainPlanAction('nope', true)).toEqual({ ok: false, error: 'unknown_plan' });
  });

  it('切换启用状态并写审计', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    vi.spyOn(plans, 'getTrainPlan').mockResolvedValue({
      id: 1, code: 'daily', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      scope: 'all', games: [], fireAt: '03:00', fireDays: [1], lastRunDate: null,
    });
    const setEnabled = vi.spyOn(plans, 'setTrainPlanEnabled').mockResolvedValue(true);
    const audit = vi.spyOn(auditMod, 'writeAudit').mockResolvedValue(undefined);
    const { toggleTrainPlanAction } = await import('../../app/admin/(authed)/train/actions');
    expect(await toggleTrainPlanAction('daily', false)).toEqual({ ok: true });
    expect(setEnabled).toHaveBeenCalledWith(expect.anything(), 'daily', false);
    expect(audit).toHaveBeenCalled();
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
