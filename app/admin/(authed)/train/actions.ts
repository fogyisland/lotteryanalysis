'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { writeAudit } from '../../../../src/lib/audit';
import { pool } from '../../../../src/lib/db/client';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import { MAX_EPOCHS, MIN_EPOCHS, DEFAULT_EPOCHS } from '../../../../src/lib/train/args';
import { cancelTrainJobRow, getTrainJob } from '../../../../src/lib/train/db';
import { cancelTrainByPid, spawnTrain, TrainRunningError } from '../../../../src/lib/train/runner';
import { getTrainPlan, isValidTrainParams } from '../../../../src/lib/train/plans';

export type TrainActionError =
  | 'no_session' | 'forbidden' | 'unknown_game' | 'invalid_epochs' | 'unknown_plan'
  | 'job_running' | 'spawn_failed' | 'not_found' | 'not_running'
  | 'kill_failed' | 'unknown';

export type StartTrainResult =
  | { ok: true; jobUuid: string }
  | { ok: false; error: TrainActionError; existingJobUuid?: string };

export type CancelTrainResult =
  | { ok: true }
  | { ok: false; error: TrainActionError };

function isKnownGame(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(GAME_META, code);
}

export async function startTrainAction(
  gameCode: string,
  epochs: number = DEFAULT_EPOCHS,
): Promise<StartTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  if (!isKnownGame(gameCode)) return { ok: false, error: 'unknown_game' };
  if (!Number.isInteger(epochs) || epochs < MIN_EPOCHS || epochs > MAX_EPOCHS) {
    return { ok: false, error: 'invalid_epochs' };
  }

  try {
    const result = await spawnTrain({
      gameCode,
      triggerUserId: guard.session.userId,
      epochs,
      trigger: 'manual',
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train',
      targetType: 'game',
      targetId: gameCode,
      detail: `epochs=${epochs}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true, jobUuid: result.jobUuid };
  } catch (error) {
    if (error instanceof TrainRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: error.existingJobUuid };
    }
    console.error('[train] 启动训练失败：', error);
    return { ok: false, error: 'spawn_failed' };
  }
}

/**
 * 按训练计划（预设）启动训练。
 *
 * 计划把轮数、批大小固化成可复用的配置：快速验证（10 轮）几分钟就能看出
 * 能不能收敛，日常训练 30 轮，完整重训 100 轮——不用每次手填。
 */
export async function startTrainByPlanAction(
  planCode: string,
  gameCode: string,
): Promise<StartTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const plan = await getTrainPlan(pool, planCode);
  if (!plan) return { ok: false, error: 'unknown_plan' };
  if (!isKnownGame(gameCode)) return { ok: false, error: 'unknown_game' };
  if (!isValidTrainParams(plan.epochs, plan.batchSize)) {
    return { ok: false, error: 'invalid_epochs' };
  }

  try {
    const result = await spawnTrain({
      gameCode,
      triggerUserId: guard.session.userId,
      epochs: plan.epochs,
      batchSize: plan.batchSize,
      trigger: 'manual',
      planCode: plan.code,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train',
      targetType: 'train_plan',
      targetId: plan.code,
      detail: `plan=${plan.code} epochs=${plan.epochs} batch=${plan.batchSize} game=${gameCode}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true, jobUuid: result.jobUuid };
  } catch (error) {
    if (error instanceof TrainRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: error.existingJobUuid };
    }
    console.error('[train] 按计划启动训练失败：', error);
    return { ok: false, error: 'spawn_failed' };
  }
}

export async function cancelTrainAction(jobUuid: string): Promise<CancelTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  if (!jobUuid) return { ok: false, error: 'not_found' };
  const job = await getTrainJob(jobUuid);
  if (!job) return { ok: false, error: 'not_found' };
  if (job.status !== 'running' && job.status !== 'pending') {
    return { ok: false, error: 'not_running' };
  }

  try {
    if (job.pid !== null) {
      const killed = cancelTrainByPid(job.pid);
      if (!killed) return { ok: false, error: 'kill_failed' };
    }
    // pending（pid 还没写回）也需要落终态，否则会一直挡住同彩种再次训练。
    const cancelled = await cancelTrainJobRow(jobUuid, 'cancelled by admin');
    if (!cancelled) return { ok: false, error: 'not_running' };

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train.cancel',
      targetType: 'train_job',
      targetId: jobUuid,
      detail: `game=${job.gameCode}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true };
  } catch (error) {
    console.error('[train] 取消训练失败：', error);
    return { ok: false, error: 'unknown' };
  }
}
