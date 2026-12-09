'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { writeAudit } from '../../../../src/lib/audit';
import { pool } from '../../../../src/lib/db/client';
import { getJob, deleteFinishedJobs } from '../../../../src/lib/jobs/db';
import { spawnCollect, JobRunningError } from '../../../../src/lib/jobs/runner';

export type JobsActionError =
  | 'no_session' | 'forbidden' | 'invalid_days' | 'cleanup_failed'
  | 'not_found' | 'not_failed' | 'job_running' | 'unknown_game' | 'spawn_failed';

export type JobsActionResult =
  | { ok: true; deleted: number }
  | { ok: false; error: JobsActionError };

export type RerunResult =
  | { ok: true; jobUuid: string }
  | { ok: false; error: JobsActionError };

/**
 * 清理历史任务行（仅已结束且早于 N 天）。默认 7 天，
 * 运行中/待运行的任务不会被删除。
 */
export async function cleanupFinishedJobsAction(olderThanDays = 7): Promise<JobsActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!Number.isInteger(olderThanDays) || olderThanDays < 1 || olderThanDays > 365) {
    return { ok: false, error: 'invalid_days' };
  }

  try {
    const deleted = await deleteFinishedJobs(olderThanDays);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'jobs.cleanup',
      targetType: 'job',
      targetId: `${olderThanDays} 天前`,
      detail: `删除 ${deleted} 条已结束任务`,
      ip: guard.ip,
    });
    revalidatePath('/admin/jobs');
    revalidatePath('/admin');
    return { ok: true, deleted };
  } catch (err) {
    console.error(`cleanupFinishedJobsAction(${olderThanDays}) failed`, err);
    return { ok: false, error: 'cleanup_failed' };
  }
}

/** 重跑失败任务对应的彩种（默认只抓最近 3 期），用于补采临时失败。 */
export async function rerunFailedJobAction(jobUuid: string): Promise<RerunResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  try {
    const job = await getJob(jobUuid);
    if (!job) return { ok: false, error: 'not_found' };
    if (job.status !== 'failed') return { ok: false, error: 'not_failed' };

    const { jobUuid: newJobUuid } = await spawnCollect({
      gameCode: job.gameCode,
      scope: 'single',
      triggerUserId: guard.session.userId,
      trigger: 'rerun',
    });

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'jobs.cleanup',
      targetType: 'job',
      targetId: job.jobUuid,
      detail: `重跑 ${job.gameCode} → ${newJobUuid}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/jobs');
    return { ok: true, jobUuid: newJobUuid };
  } catch (err) {
    if (err instanceof JobRunningError) return { ok: false, error: 'job_running' };
    console.error(`rerunFailedJobAction(${jobUuid}) failed`, err);
    return { ok: false, error: 'spawn_failed' };
  }
}
