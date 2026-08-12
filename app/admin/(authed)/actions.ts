'use server';

import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { getSession } from '../../../src/lib/auth/session';
import { SOURCES } from '../../../src/lib/sources/registry';
import { spawnCollect, cancelByPid, JobRunningError } from '../../../src/lib/jobs/runner';
import { rollbackJob, UnknownJobError, NoBatchError } from '../../../src/lib/jobs/rollback';
import { getJob } from '../../../src/lib/jobs/db';
import type {
  TriggerResult, TriggerAllResult, CancelResult, RollbackResult,
} from './action-types';

export async function triggerCollectAction(gameCode: string): Promise<TriggerResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  if (!SOURCES.some(s => s.code === gameCode)) {
    return { ok: false, error: 'unknown_game' };
  }

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const { jobUuid } = spawnCollect(db, {
      gameCode,
      scope: 'single',
      triggerUserId: session.userId,
    });
    return { ok: true, jobUuid };
  } catch (e) {
    if (e instanceof JobRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: e.existingJobUuid };
    }
    return { ok: false, error: 'spawn_failed' };
  } finally {
    db.close();
  }
}

export async function triggerCollectAllAction(): Promise<TriggerAllResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const jobUuids: string[] = [];
  for (const source of SOURCES) {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      const { jobUuid } = spawnCollect(db, {
        gameCode: source.code,
        scope: 'all',
        triggerUserId: session.userId,
      });
      jobUuids.push(jobUuid);
    } catch (e) {
      if (e instanceof JobRunningError) {
        // 同 game 已 running → skip，不 abort 整批
        continue;
      }
    } finally {
      db.close();
    }
  }
  return { ok: true, jobUuids };
}

export async function cancelJobAction(jobUuid: string): Promise<CancelResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const job = getJob(db, jobUuid);
    if (!job) return { ok: false, error: 'not_found' };
    if (job.status !== 'running' || job.pid === null) {
      return { ok: false, error: 'not_running' };
    }
    cancelByPid(job.pid);
    return { ok: true };
  } finally {
    db.close();
  }
}

export async function rollbackJobAction(jobUuid: string): Promise<RollbackResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const { deletedDraws } = rollbackJob(db, jobUuid);
    return { ok: true, deletedDraws };
  } catch (e) {
    if (e instanceof UnknownJobError) return { ok: false, error: 'unknown_job' };
    if (e instanceof NoBatchError) return { ok: false, error: 'no_batch' };
    return { ok: false, error: 'unknown_job' };
  } finally {
    db.close();
  }
}