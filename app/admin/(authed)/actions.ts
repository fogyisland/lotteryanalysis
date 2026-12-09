'use server';

import { getSession } from '../../../src/lib/auth/session';
import { SOURCES } from '../../../src/lib/sources/registry';
import { spawnCollect, cancelByPid, JobRunningError } from '../../../src/lib/jobs/runner';
import { rollbackJob, UnknownJobError, NoBatchError } from '../../../src/lib/jobs/rollback';
import { getJob } from '../../../src/lib/jobs/db';
import type {
  TriggerResult, TriggerAllResult, CancelResult, RollbackResult, CollectMode,
} from './action-types';

export async function triggerCollectAction(
  gameCode: string,
  mode: CollectMode = 'recent',
): Promise<TriggerResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  if (!SOURCES.some(s => s.code === gameCode)) {
    return { ok: false, error: 'unknown_game' };
  }

  try {
    const { jobUuid } = await spawnCollect({
      gameCode,
      scope: 'single',
      triggerUserId: session.userId,
      full: mode === 'full',
      trigger: 'manual',
    });
    return { ok: true, jobUuid };
  } catch (e) {
    if (e instanceof JobRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: e.existingJobUuid };
    }
    return { ok: false, error: 'spawn_failed' };
  }
}

export async function triggerCollectAllAction(
  mode: CollectMode = 'recent',
): Promise<TriggerAllResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const jobUuids: string[] = [];
  for (const source of SOURCES) {
    try {
      const { jobUuid } = await spawnCollect({
        gameCode: source.code,
        scope: 'all',
        triggerUserId: session.userId,
        full: mode === 'full',
        trigger: 'manual',
      });
      jobUuids.push(jobUuid);
    } catch (e) {
      if (e instanceof JobRunningError) {
        // 同 game 已 running → skip，不 abort 整批
        continue;
      }
    }
  }
  return { ok: true, jobUuids };
}

export async function cancelJobAction(jobUuid: string): Promise<CancelResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const job = await getJob(jobUuid);
  if (!job) return { ok: false, error: 'not_found' };
  if (job.status !== 'running' || job.pid === null) {
    return { ok: false, error: 'not_running' };
  }
  cancelByPid(job.pid);
  return { ok: true };
}

export async function rollbackJobAction(jobUuid: string): Promise<RollbackResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  try {
    const { deletedDraws } = await rollbackJob(jobUuid);
    return { ok: true, deletedDraws };
  } catch (e) {
    if (e instanceof UnknownJobError) return { ok: false, error: 'unknown_job' };
    if (e instanceof NoBatchError) return { ok: false, error: 'no_batch' };
    return { ok: false, error: 'unknown_job' };
  }
}
