// src/lib/train/queue.ts
//
// 顺序训练队列：后台「按顺序训练全部模型」按钮把任务一次性入队，
// 调度器（src/lib/scheduler/tick.ts）每分钟推进一次 —— 上一个训完自动起下一个。
//
// 为什么要有队列，而不是在页面里「训完一个再点下一个」：
//   · 一次全量重训是 12 个任务（8 个主号区 + 4 个特别号区），纯 JS 后端下
//     每个任务几十分钟到几小时 —— 没人会一直开着后台页面等。
//   · 队列落库：关页面、重启服务都不中断。
//
// 串行仍然由 spawnTrain 的全局闸门保证（同一时刻只跑一个训练）；队列只负责
// 「下一个该训谁」—— 抢不到闸门（管理员手动起了别的训练）就等下一个 tick。

import { randomUUID } from 'node:crypto';
import { pool } from '../db/client';
import { firstRow, toMySQLDatetime } from '../db/util';
import { GAME_META } from '../predict/game-meta';
import { getTrainJob, listActiveTrainJobs, reapDeadTrainJobs } from './db';
import { spawnTrain, TrainRunningError } from './runner';

export type TrainQueueZone = 'main' | 'special';
export type TrainQueueStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TrainQueueItem {
  id: number;
  /** 一次「按顺序训练」的批次号；同一批的任务按 id 升序依次执行。 */
  runId: string;
  gameCode: string;
  zone: TrainQueueZone;
  epochs: number | null;
  batchSize: number | null;
  planCode: string | null;
  triggerUserId: number | null;
  status: TrainQueueStatus;
  /** 关联的训练任务（model_train_jobs.job_uuid）；启动前为 null。 */
  jobUuid: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

interface TrainQueueRow {
  id: number;
  run_id: string;
  game_code: string;
  zone: string;
  epochs: number | null;
  batch_size: number | null;
  plan_code: string | null;
  trigger_user_id: number | null;
  status: string;
  job_uuid: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const QUEUE_COLUMNS = `id, run_id, game_code, zone, epochs, batch_size, plan_code,
       trigger_user_id, status, job_uuid, error, created_at, updated_at`;

function rowToItem(row: TrainQueueRow): TrainQueueItem {
  return {
    id: row.id,
    runId: row.run_id,
    gameCode: row.game_code,
    zone: row.zone === 'special' ? 'special' : 'main',
    epochs: row.epochs === null || row.epochs === undefined ? null : Number(row.epochs),
    batchSize: row.batch_size === null || row.batch_size === undefined ? null : Number(row.batch_size),
    planCode: row.plan_code ?? null,
    triggerUserId: row.trigger_user_id === null || row.trigger_user_id === undefined
      ? null
      : Number(row.trigger_user_id),
    status: row.status as TrainQueueStatus,
    jobUuid: row.job_uuid ?? null,
    error: row.error ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function nowText(): string {
  return toMySQLDatetime(new Date().toISOString());
}

/**
 * 顺序训练的目标清单：按彩种目录顺序，每个彩种先主号区，有特别号的再特别号区。
 *
 * 目录顺序 = `GAME_META` 的键顺序（ssq、3d、qlc、kl8、dlt、pl3、pl5、qxc），
 * 与训练页卡片的顺序一致，管理员看到的「下一个」和队列里的顺序是同一个。
 */
export function sequentialTrainingTargets(): Array<{ gameCode: string; zone: TrainQueueZone }> {
  const targets: Array<{ gameCode: string; zone: TrainQueueZone }> = [];
  for (const [gameCode, meta] of Object.entries(GAME_META)) {
    targets.push({ gameCode, zone: 'main' });
    if (meta.specialPick !== null) targets.push({ gameCode, zone: 'special' });
  }
  return targets;
}

/** 已有顺序训练在进行（不能再入队一批）。 */
export class TrainQueueActiveError extends Error {
  constructor(public readonly runId: string) {
    super(`顺序训练队列 ${runId} 还在进行`);
  }
}

/** 还没结束（排队中 / 训练中）的队列项，按入队顺序。 */
export async function listActiveTrainQueue(): Promise<TrainQueueItem[]> {
  const [rows] = await pool.query(
    `SELECT ${QUEUE_COLUMNS} FROM train_queue
      WHERE status IN ('queued', 'running') ORDER BY id ASC`,
    [],
  );
  return (rows as TrainQueueRow[]).map(rowToItem);
}

/** 最近一批「按顺序训练」的全部队列项（含已结束的），按入队顺序。 */
export async function listLatestTrainQueue(): Promise<TrainQueueItem[]> {
  const [rows] = await pool.query(
    `SELECT ${QUEUE_COLUMNS} FROM train_queue
      WHERE run_id = (SELECT run_id FROM train_queue ORDER BY id DESC LIMIT 1)
      ORDER BY id ASC`,
    [],
  );
  return (rows as TrainQueueRow[]).map(rowToItem);
}

/**
 * 把「全部模型按顺序重训」入队。
 *
 * 已有未结束的队列时抛 TrainQueueActiveError —— 两批并行没有意义（串行闸门
 * 反正只跑一个），只会把「下一个训谁」搅乱。
 */
export async function enqueueSequentialTraining(opts: {
  epochs: number | null;
  batchSize: number | null;
  planCode: string | null;
  triggerUserId: number | null;
}): Promise<{ runId: string; items: TrainQueueItem[] }> {
  const active = await listActiveTrainQueue();
  if (active.length > 0) throw new TrainQueueActiveError(active[0]!.runId);

  const targets = sequentialTrainingTargets();
  if (targets.length === 0) throw new Error('没有可训练的彩种');

  const runId = randomUUID();
  const now = nowText();
  await pool.query(
    `INSERT INTO train_queue (
       run_id, game_code, zone, epochs, batch_size, plan_code,
       trigger_user_id, status, job_uuid, error, created_at, updated_at
     ) VALUES ?`,
    [targets.map((target) => [
      runId, target.gameCode, target.zone, opts.epochs, opts.batchSize, opts.planCode,
      opts.triggerUserId, 'queued', null, null, now, now,
    ])],
  );

  // 刚插入的这批 id 最大 → listLatestTrainQueue 拿到的就是它。
  const items = await listLatestTrainQueue();
  return { runId, items };
}

async function updateQueueItem(
  id: number,
  fields: { status?: TrainQueueStatus; jobUuid?: string | null; error?: string | null },
): Promise<boolean> {
  const sets: string[] = ['updated_at = ?'];
  const args: Array<string | number | null> = [nowText()];
  if (fields.status !== undefined) {
    sets.push('status = ?');
    args.push(fields.status);
  }
  if (fields.jobUuid !== undefined) {
    sets.push('job_uuid = ?');
    args.push(fields.jobUuid);
  }
  if (fields.error !== undefined) {
    sets.push('error = ?');
    args.push(fields.error);
  }
  args.push(id);
  const [result] = await pool.query(
    `UPDATE train_queue SET ${sets.join(', ')} WHERE id = ?`,
    args,
  );
  return (result as { affectedRows?: number }).affectedRows === 1;
}

export interface TrainQueuePumpResult {
  /** 本次启动的队列项（null = 没启动）。 */
  started: TrainQueueItem | null;
  /** 本次结算的队列项（关联的训练任务已进入终态）。 */
  settled: TrainQueueItem[];
  /** 队列里还没结束的项数。 */
  remaining: number;
  /** 启动失败的原因（null = 没失败）；调用方据此记日志。 */
  startError: string | null;
}

/**
 * 推进队列一步：结算已结束的任务 → 机器空闲时起下一个。
 *
 * 幂等、随时可调：调度器每分钟调一次，入队后的 Server Action 也立刻调一次
 * （省掉最多 60 秒的等待）。并发调用是安全的 —— spawnTrain 自己的闸门保证
 * 同一时刻只会有一个训练真的起来，另一个拿到 TrainRunningError 后什么都不做。
 *
 * 失败不阻塞队列：某个任务起不来（脚本拒绝、参数错、插行失败）就把它标成
 * failed，下一个 tick 继续训后面的 —— 否则一个坏彩种会把整批卡死。
 */
export async function pumpTrainQueue(): Promise<TrainQueuePumpResult> {
  const result: TrainQueuePumpResult = {
    started: null,
    settled: [],
    remaining: 0,
    startError: null,
  };

  let active = await listActiveTrainQueue();
  if (active.length === 0) return result;

  // ① 先回收僵尸任务：进程已经没了但状态还停在 running 的行，否则它会一直
  //    挡着下面的「结算」（与训练页自愈、调度器看门狗同一个口径）。
  await reapDeadTrainJobs();

  // ② 结算：running 项关联的训练任务已经结束 → 把终态同步到队列项。
  for (const item of active) {
    if (item.status !== 'running') continue;
    const job = item.jobUuid ? await getTrainJob(item.jobUuid) : null;
    if (!job) {
      const error = '关联的训练任务行不存在';
      await updateQueueItem(item.id, { status: 'failed', error });
      result.settled.push({ ...item, status: 'failed', error });
      continue;
    }
    if (job.status === 'pending' || job.status === 'running') continue; // 还在跑
    const error = job.error ?? null;
    await updateQueueItem(item.id, { status: job.status, error });
    result.settled.push({ ...item, status: job.status, error });
  }

  // ③ 启动：机器空闲（没有活着的训练任务）时，起队首的 queued 项。
  const alive = await listActiveTrainJobs();
  active = await listActiveTrainQueue();
  result.remaining = active.length;
  if (alive.length > 0) return result;

  const next = active.find((item) => item.status === 'queued');
  if (!next) return result;

  try {
    const { jobUuid } = await spawnTrain({
      gameCode: next.gameCode,
      triggerUserId: next.triggerUserId,
      ...(next.epochs !== null ? { epochs: next.epochs } : {}),
      ...(next.batchSize !== null ? { batchSize: next.batchSize } : {}),
      ...(next.planCode !== null ? { planCode: next.planCode } : {}),
      trigger: 'manual',
      zone: next.zone,
    });
    await updateQueueItem(next.id, { status: 'running', jobUuid, error: null });
    result.started = { ...next, status: 'running', jobUuid, error: null };
  } catch (error) {
    if (error instanceof TrainRunningError) {
      // 闸门被别的训练占着（管理员手动起的）：不标失败，等下一个 tick。
      return result;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[train-queue] 启动 ${next.gameCode}/${next.zone} 失败：`, error);
    await updateQueueItem(next.id, { status: 'failed', error: message });
    result.startError = message;
    result.remaining = Math.max(0, active.length - 1);
  }
  return result;
}

/**
 * 停止队列：把所有未结束的队列项标成 cancelled。
 *
 * 正在跑的那个任务**不会**在这里杀 —— 它是独立进程，调用方（Server Action）
 * 拿到 jobUuid 后自己去取消（杀进程 + 落终态），这样「停队列」和「取消任务」
 * 的进程处理逻辑只有一份。
 */
export async function cancelTrainQueue(): Promise<{ cancelled: number; runningJobUuids: string[] }> {
  const active = await listActiveTrainQueue();
  const runningJobUuids = active
    .filter((item) => item.status === 'running' && item.jobUuid !== null)
    .map((item) => item.jobUuid as string);
  const [result] = await pool.query(
    `UPDATE train_queue SET status = 'cancelled', updated_at = ?
      WHERE status IN ('queued', 'running')`,
    [nowText()],
  );
  return {
    cancelled: (result as { affectedRows?: number }).affectedRows ?? 0,
    runningJobUuids,
  };
}

/** 单个队列项（测试与调试用）。 */
export async function getTrainQueueItem(id: number): Promise<TrainQueueItem | null> {
  const [rows] = await pool.query(
    `SELECT ${QUEUE_COLUMNS} FROM train_queue WHERE id = ? LIMIT 1`,
    [id],
  );
  const row = firstRow<TrainQueueRow>(rows);
  return row ? rowToItem(row) : null;
}
