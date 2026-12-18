'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { writeAudit } from '../../../../src/lib/audit';
import { pool } from '../../../../src/lib/db/client';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import {
  MAX_EPOCHS, MIN_EPOCHS, DEFAULT_EPOCHS, MAX_BATCH_SIZE, MIN_BATCH_SIZE,
} from '../../../../src/lib/train/args';
import { cancelTrainJobRow, getTrainJob } from '../../../../src/lib/train/db';
import { cancelTrainByPid, spawnTrain, TrainRunningError } from '../../../../src/lib/train/runner';
import {
  cancelTrainQueue, enqueueSequentialTraining, pumpTrainQueue, TrainQueueActiveError,
} from '../../../../src/lib/train/queue';
import { getTrainPlan, isValidTrainParams, upsertTrainPlan, setTrainPlanEnabled } from '../../../../src/lib/train/plans';
import { getTrainConfig, writeSetting } from '../../../../src/lib/settings';

export type TrainActionError =
  | 'no_session' | 'forbidden' | 'unknown_game' | 'invalid_epochs' | 'unknown_plan'
  | 'job_running' | 'spawn_failed' | 'not_found' | 'not_running'
  | 'kill_failed' | 'invalid_params' | 'queue_active' | 'unknown';

export type StartTrainResult =
  | { ok: true; jobUuid: string }
  | { ok: false; error: TrainActionError; existingJobUuid?: string };

export type CancelTrainResult =
  | { ok: true }
  | { ok: false; error: TrainActionError };

export type StartTrainQueueResult =
  | { ok: true; runId: string; enqueued: number; firstJobUuid: string | null }
  | { ok: false; error: TrainActionError };

export type CancelTrainQueueResult =
  | { ok: true; cancelled: number }
  | { ok: false; error: TrainActionError };

export type SavePlanResult =
  | { ok: true }
  | { ok: false; error: TrainActionError };

export type SaveTrainSettingsResult =
  | { ok: true }
  | { ok: false; error: TrainActionError };

/**
 * 保存训练参数默认值（后台「训练设置」页）。
 *
 * 存起来之前，训练页的轮数是组件里的局部 state —— 刷新一次就回到 100，
 * 想用 30 轮每次都得重填。默认值落库后，训练页打开就是这个值。
 */
export async function saveTrainSettingsAction(input: {
  defaultEpochs: number;
  defaultBatchSize: number;
}): Promise<SaveTrainSettingsResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const epochs = Number(input.defaultEpochs);
  const batchSize = Number(input.defaultBatchSize);
  if (!Number.isInteger(epochs) || epochs < MIN_EPOCHS || epochs > MAX_EPOCHS) {
    return { ok: false, error: 'invalid_epochs' };
  }
  if (!Number.isInteger(batchSize) || batchSize < MIN_BATCH_SIZE || batchSize > MAX_BATCH_SIZE) {
    return { ok: false, error: 'invalid_params' };
  }

  try {
    await writeSetting(pool, 'train', { defaultEpochs: epochs, defaultBatchSize: batchSize });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train_settings.update',
      targetType: 'train_settings',
      targetId: 'train',
      detail: `defaultEpochs=${epochs} defaultBatchSize=${batchSize}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train-settings');
    revalidatePath('/admin/train');
    return { ok: true };
  } catch (error) {
    console.error('[train] 保存训练设置失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/** 训练预设的可编辑字段。 */
export interface TrainPlanInput {
  code: string;
  name: string;
  enabled: boolean;
  epochs: number;
  batchSize: number;
  /** 限定彩种；空数组 = 全部彩种。 */
  games: string[];
  /** 触发时刻 HH:mm；空 = 不自动触发。 */
  fireAt: string;
  /** 每周哪几天（0=周日）；null = 不限定。 */
  fireDays: number[] | null;
}

function isKnownGame(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(GAME_META, code);
}

/** 合法时刻：HH:mm 且小时 00–23、分钟 00–59。 */
function isValidHhmm(value: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

export async function startTrainAction(
  gameCode: string,
  epochs: number = DEFAULT_EPOCHS,
  zone: 'main' | 'special' = 'main',
): Promise<StartTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  if (!isKnownGame(gameCode)) return { ok: false, error: 'unknown_game' };
  if (!Number.isInteger(epochs) || epochs < MIN_EPOCHS || epochs > MAX_EPOCHS) {
    return { ok: false, error: 'invalid_epochs' };
  }
  if (zone !== 'main' && zone !== 'special') return { ok: false, error: 'invalid_params' };

  try {
    const result = await spawnTrain({
      gameCode,
      triggerUserId: guard.session.userId,
      epochs,
      trigger: 'manual',
      zone,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train',
      targetType: 'game',
      targetId: gameCode,
      detail: `epochs=${epochs}, zone=${zone}`,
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
  zone: 'main' | 'special' = 'main',
): Promise<StartTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const plan = await getTrainPlan(pool, planCode);
  if (!plan) return { ok: false, error: 'unknown_plan' };
  if (!isKnownGame(gameCode)) return { ok: false, error: 'unknown_game' };
  if (zone !== 'main' && zone !== 'special') return { ok: false, error: 'invalid_params' };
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
      zone,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train',
      targetType: 'train_plan',
      targetId: plan.code,
      detail: `plan=${plan.code} epochs=${plan.epochs} batch=${plan.batchSize} game=${gameCode} zone=${zone}`,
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

/**
 * 保存训练预设（轮数 / 批大小 / 覆盖彩种 / 自动执行时间 / 启用状态）。
 *
 * 这是「训练轮数」的总开关：预设里的轮数既用于手动按预设启动，
 * 也用于周计划自动触发。
 */
export async function saveTrainPlanAction(input: TrainPlanInput): Promise<SavePlanResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const code = input.code.trim();
  const name = input.name.trim();
  if (!code || !name) return { ok: false, error: 'invalid_params' };
  if (!isValidTrainParams(input.epochs, input.batchSize)) {
    return { ok: false, error: 'invalid_epochs' };
  }
  // 触发时刻：空 = 不自动触发；否则必须是合法的 HH:mm（00–23 点、00–59 分）
  const fireAt = input.fireAt.trim();
  if (fireAt !== '' && !isValidHhmm(fireAt)) {
    return { ok: false, error: 'invalid_params' };
  }
  // 每周哪几天：只能是 0..6
  const fireDays = input.fireDays === null
    ? null
    : input.fireDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (fireDays !== null && fireDays.length === 0) {
    return { ok: false, error: 'invalid_params' };
  }
  // 彩种必须是已知的
  const games = input.games.filter((g) => isKnownGame(g));

  try {
    await upsertTrainPlan(pool, {
      code,
      name,
      enabled: input.enabled,
      epochs: input.epochs,
      batchSize: input.batchSize,
      // 勾选彩种 = 这些都训；不勾 = 全部彩种。
      scope: 'all',
      games,
      fireAt,
      fireDays,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train_plan.update',
      targetType: 'train_plan',
      targetId: code,
      detail:
        `epochs=${input.epochs} batch=${input.batchSize} games=${games.length > 0 ? games.join('|') : 'all'}`
        + ` fireAt=${fireAt || 'none'} days=${fireDays ? fireDays.join('|') : 'any'}`
        + ` enabled=${input.enabled ? 1 : 0}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true };
  } catch (error) {
    console.error('[train] 保存训练预设失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/** 只切换训练预设的启用状态（不改其它字段）。 */
export async function toggleTrainPlanAction(
  code: string,
  enabled: boolean,
): Promise<SavePlanResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const plan = await getTrainPlan(pool, code);
  if (!plan) return { ok: false, error: 'unknown_plan' };

  try {
    await setTrainPlanEnabled(pool, code, enabled);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train_plan.toggle',
      targetType: 'train_plan',
      targetId: code,
      detail: `enabled=${enabled ? 1 : 0}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true };
  } catch (error) {
    console.error('[train] 切换训练预设失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 停掉一个训练任务：杀进程 + 落终态。
 *
 * 后台「取消」按钮与「停止顺序训练队列」共用这一份进程处理逻辑 ——
 * 两边各写一遍的话，pid 为 null 的 pending 行、杀进程失败这些分支迟早会走偏。
 */
async function stopTrainJob(
  jobUuid: string,
  reason: string,
): Promise<{ error: TrainActionError | null; gameCode: string | null }> {
  const job = await getTrainJob(jobUuid);
  if (!job) return { error: 'not_found', gameCode: null };
  if (job.status !== 'running' && job.status !== 'pending') {
    return { error: 'not_running', gameCode: job.gameCode };
  }
  if (job.pid !== null && !cancelTrainByPid(job.pid)) {
    return { error: 'kill_failed', gameCode: job.gameCode };
  }
  // pending（pid 还没写回）也需要落终态，否则会一直挡住同彩种再次训练。
  const cancelled = await cancelTrainJobRow(jobUuid, reason);
  if (!cancelled) return { error: 'not_running', gameCode: job.gameCode };
  return { error: null, gameCode: job.gameCode };
}

export async function cancelTrainAction(jobUuid: string): Promise<CancelTrainResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  if (!jobUuid) return { ok: false, error: 'not_found' };

  try {
    const { error, gameCode } = await stopTrainJob(jobUuid, 'cancelled by admin');
    if (error) return { ok: false, error };

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train.cancel',
      targetType: 'train_job',
      targetId: jobUuid,
      detail: `game=${gameCode}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true };
  } catch (error) {
    console.error('[train] 取消训练失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 「按顺序训练全部模型」：把 8 个主号区 + 4 个特别号区一次性入队，并立刻推进一步。
 *
 * 队列落库，由调度器每分钟推进（上一个训完自动起下一个）—— 关掉页面、重启服务
 * 都不中断。参数与单彩种训练一致：选了预设就用预设的轮数/批大小，否则用传入的
 * 轮数 + 「训练设置」里的默认批大小。
 */
export async function startTrainQueueAction(
  input: { epochs?: number; planCode?: string | null },
): Promise<StartTrainQueueResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  let epochs: number;
  let batchSize: number;
  let planCode: string | null = null;
  if (input.planCode) {
    const plan = await getTrainPlan(pool, input.planCode);
    if (!plan) return { ok: false, error: 'unknown_plan' };
    if (!isValidTrainParams(plan.epochs, plan.batchSize)) {
      return { ok: false, error: 'invalid_epochs' };
    }
    epochs = plan.epochs;
    batchSize = plan.batchSize;
    planCode = plan.code;
  } else {
    const requested = Number(input.epochs);
    if (!Number.isInteger(requested) || requested < MIN_EPOCHS || requested > MAX_EPOCHS) {
      return { ok: false, error: 'invalid_epochs' };
    }
    epochs = requested;
    batchSize = (await getTrainConfig(pool)).defaultBatchSize;
  }

  try {
    const { runId, items } = await enqueueSequentialTraining({
      epochs,
      batchSize,
      planCode,
      triggerUserId: guard.session.userId,
    });

    // 立刻推一次：省掉最多 60 秒的等待。推不动也没关系（已入队，下一个 tick 会起）。
    let firstJobUuid: string | null = null;
    try {
      firstJobUuid = (await pumpTrainQueue()).started?.jobUuid ?? null;
    } catch (error) {
      console.error('[train] 入队后立即启动失败（下一个调度 tick 会重试）：', error);
    }

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train_queue.start',
      targetType: 'train_queue',
      targetId: runId,
      detail: `tasks=${items.length} epochs=${epochs} batch=${batchSize}`
        + (planCode ? ` plan=${planCode}` : ''),
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true, runId, enqueued: items.length, firstJobUuid };
  } catch (error) {
    if (error instanceof TrainQueueActiveError) {
      return { ok: false, error: 'queue_active' };
    }
    console.error('[train] 入队顺序训练失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/** 停止顺序训练队列：未开始的全部作废，正在跑的那个任务一并取消。 */
export async function cancelTrainQueueAction(): Promise<CancelTrainQueueResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  try {
    const { cancelled, runningJobUuids } = await cancelTrainQueue();
    const failures: string[] = [];
    for (const jobUuid of runningJobUuids) {
      const { error } = await stopTrainJob(jobUuid, '顺序训练队列已停止');
      // not_running = 刚好自己结束了，不是失败。
      if (error && error !== 'not_running') failures.push(`${jobUuid}:${error}`);
    }

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'model.train_queue.cancel',
      targetType: 'train_queue',
      targetId: runningJobUuids[0] ?? null,
      detail: `cancelled=${cancelled} stopped=${runningJobUuids.length}`
        + (failures.length > 0 ? ` failures=${failures.join(',')}` : ''),
      ip: guard.ip,
    });
    revalidatePath('/admin/train');
    return { ok: true, cancelled };
  } catch (error) {
    console.error('[train] 停止顺序训练队列失败：', error);
    return { ok: false, error: 'unknown' };
  }
}
