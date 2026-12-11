// LSTM 训练任务的数据层。
//
// 不复用 jobs 表：采集任务与训练任务的生命周期、单飞键、日志目录都不同，
// 混在一起会污染任务中心的筛选与回滚语义（回滚按 batch_id 删 draws，
// 训练任务没有 batch 概念），因此单独一张 model_train_jobs 表。

import { randomUUID } from 'node:crypto';
import { pool, type Db } from '../db/client';
import { firstRow, toMySQLDatetime } from '../db/util';
import { pidAlive } from '../scheduler/pid-alive';

export type TrainJobStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
export type TrainScope = 'single' | 'all';

export interface TrainJobOptions {
  epochs?: number;
  batchSize?: number;
  /** 触发来源：'manual' = 后台按钮，'scheduled' = 将来可能的定时训练。 */
  trigger?: string;
}

export interface TrainJob {
  id: number;
  jobUuid: string;
  gameCode: string;
  scope: TrainScope;
  status: TrainJobStatus;
  triggerUserId: number | null;
  startedAt: string;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: TrainJobOptions;
  /** 训练结束时的损失（二元交叉熵）；没记到时为 null。 */
  finalLoss: number | null;
  /** 产出的模型版本号（data/models/history/<彩种>/<版本>-*）。 */
  artifactVersion: string | null;
  /** 训练用到的数据快照（最后一期期号@日期）—— 判断模型是否过时。 */
  dataSnapshot: string | null;
  /** 载入训练的期数（用了多少期数据）；没记到时为 null。 */
  trainDraws: number | null;
}

export interface TrainJobInsert {
  jobUuid: string;
  gameCode: string;
  scope: TrainScope;
  status: TrainJobStatus;
  triggerUserId: number | null;
  pid: number | null;
  logPath: string;
  options: TrainJobOptions;
}

export interface TrainStatusUpdate {
  status?: TrainJobStatus;
  finishedAt?: string | null;
  pid?: number | null;
  exitCode?: number | null;
  error?: string | null;
}

interface TrainJobRow {
  id: number;
  job_uuid: string;
  game_code: string;
  scope: string;
  status: string;
  trigger_user_id: number | null;
  started_at: string;
  finished_at: string | null;
  pid: number | null;
  log_path: string;
  exit_code: number | null;
  error: string | null;
  options: string;
  final_loss: number | string | null;
  artifact_version: string | null;
  data_snapshot: string | null;
  train_draws: number | string | null;
}

const COLUMN_MAP: Record<keyof TrainStatusUpdate, string> = {
  status: 'status',
  finishedAt: 'finished_at',
  pid: 'pid',
  exitCode: 'exit_code',
  error: 'error',
};

function rowToTrainJob(row: TrainJobRow): TrainJob {
  let options: TrainJobOptions = {};
  try {
    options = row.options ? (JSON.parse(row.options) as TrainJobOptions) : {};
  } catch {
    options = {};
  }
  // MySQL 的 DOUBLE 可能以字符串返回（取决于驱动与列定义），统一转 number。
  const loss = row.final_loss === null || row.final_loss === undefined
    ? null
    : Number(row.final_loss);
  const draws = row.train_draws === null || row.train_draws === undefined
    ? null
    : Number(row.train_draws);
  return {
    id: row.id,
    jobUuid: row.job_uuid,
    gameCode: row.game_code,
    scope: row.scope as TrainScope,
    status: row.status as TrainJobStatus,
    triggerUserId: row.trigger_user_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    pid: row.pid,
    logPath: row.log_path,
    exitCode: row.exit_code,
    error: row.error,
    options,
    finalLoss: loss !== null && Number.isFinite(loss) ? loss : null,
    artifactVersion: row.artifact_version,
    dataSnapshot: row.data_snapshot,
    trainDraws: draws !== null && Number.isFinite(draws) ? draws : null,
  };
}

export async function insertTrainJob(job: TrainJobInsert): Promise<TrainJob> {
  await pool.query(
    `INSERT INTO model_train_jobs (
       job_uuid, game_code, scope, status,
       trigger_user_id, pid, log_path, exit_code, error, options
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      job.jobUuid, job.gameCode, job.scope, job.status,
      job.triggerUserId, job.pid, job.logPath, null, null,
      JSON.stringify(job.options ?? {}),
    ],
  );
  const fetched = await getTrainJob(job.jobUuid);
  if (!fetched) throw new Error('insertTrainJob succeeded but getTrainJob returned null');
  return fetched;
}

/**
 * 记录一次**手工命令行训练**的完成情况。
 *
 * 后台训练由 runner 先建行（pending→running）、跑完再更新终态；
 * 命令行训练没有 job-id，就没有行 —— 「模型与训练记录」里也就看不到它。
 * 这里在训练成功时直接插入一条**已完成**的记录（含产出指标），
 * 让手工训出来的模型同样出现在训练历史里。
 *
 * 只在成功时插：中断的手工训练没有产物模型可指，留一条 running 的行反而误导。
 */
export async function insertCompletedTrainJob(job: {
  jobUuid: string;
  gameCode: string;
  scope: TrainScope;
  logPath: string;
  options: TrainJobOptions;
  finalLoss: number | null;
  artifactVersion: string | null;
  dataSnapshot: string | null;
  trainDraws: number | null;
}): Promise<TrainJob> {
  await pool.query(
    `INSERT INTO model_train_jobs (
       job_uuid, game_code, scope, status, finished_at,
       log_path, exit_code, options, final_loss, artifact_version, data_snapshot, train_draws
     ) VALUES (?, ?, ?, 'done', NOW(), ?, 0, ?, ?, ?, ?, ?)`,
    [
      job.jobUuid,
      job.gameCode,
      job.scope,
      job.logPath,
      JSON.stringify(job.options ?? {}),
      job.finalLoss,
      job.artifactVersion,
      job.dataSnapshot,
      job.trainDraws,
    ],
  );
  const fetched = await getTrainJob(job.jobUuid);
  if (!fetched) throw new Error('insertCompletedTrainJob succeeded but getTrainJob returned null');
  return fetched;
}

function buildUpdate(fields: TrainStatusUpdate): { sets: string[]; args: Array<string | number | null> } {
  const sets: string[] = [];
  const args: Array<string | number | null> = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    sets.push(`${COLUMN_MAP[key as keyof TrainStatusUpdate]} = ?`);
    args.push(value as string | number | null);
  }
  return { sets, args };
}

export async function updateTrainJobStatus(
  jobUuid: string,
  fields: TrainStatusUpdate,
): Promise<void> {
  const { sets, args } = buildUpdate(fields);
  if (sets.length === 0) return;
  args.push(jobUuid);
  await pool.query(`UPDATE model_train_jobs SET ${sets.join(', ')} WHERE job_uuid = ?`, args);
}

/**
 * 结束一条训练任务：只允许把 pending/running 改成终态。
 *
 * 取消操作会先把状态写成 cancelled；训练进程随后完成时如果无条件写入
 * done，就会覆盖取消状态。用 WHERE 限定活动状态后，后到的写入影响 0 行，
 * 状态以先到者为准。
 */
export async function finishTrainJob(
  jobUuid: string,
  status: Extract<TrainJobStatus, 'done' | 'failed' | 'cancelled'>,
  error: string | null,
  exitCode: number,
): Promise<boolean> {
  const [result] = await pool.query(
    `UPDATE model_train_jobs
        SET status = ?, finished_at = ?, error = ?, exit_code = ?
      WHERE job_uuid = ? AND status IN ('pending', 'running')`,
    [status, toMySQLDatetime(new Date().toISOString()), error, exitCode, jobUuid],
  );
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/**
 * 把活动中的训练任务标记为已取消。
 * 返回 false 表示任务已经进入终态（例如训练刚好完成），调用方应按 not_running 处理。
 */
export async function cancelTrainJobRow(jobUuid: string, error: string | null = null): Promise<boolean> {
  const [result] = await pool.query(
    `UPDATE model_train_jobs
        SET status = 'cancelled', finished_at = ?, error = ?, exit_code = 1
      WHERE job_uuid = ? AND status IN ('pending', 'running')`,
    [toMySQLDatetime(new Date().toISOString()), error, jobUuid],
  );
  return (result as { affectedRows?: number }).affectedRows === 1;
}

export async function getTrainJob(jobUuid: string): Promise<TrainJob | null> {
  const [rows] = await pool.query(`SELECT * FROM model_train_jobs WHERE job_uuid = ?`, [jobUuid]);
  const row = firstRow<TrainJobRow>(rows);
  return row ? rowToTrainJob(row) : null;
}

/**
 * 记录一次训练的产出：最终损失、模型版本号、数据快照、载入的期数。
 *
 * 这四项决定了「这个模型是什么」：
 *   · final_loss      收敛到什么程度
 *   · artifact_version 指向 data/models/history/<game>/<version>-*.json
 *   · data_snapshot   训练时数据里的最后一期（期号+日期），用来判断模型是否过时
 *   · train_draws     实际载入训练的期数 —— 知道用了多少期数据才知道模型的分量
 *                      （大乐透剔掉旧历史分片后是 1945 期，不是全量 2959 期）
 */
export async function recordTrainMetrics(
  jobUuid: string,
  metrics: {
    finalLoss: number | null;
    artifactVersion: string | null;
    dataSnapshot: string | null;
    trainDraws?: number | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE model_train_jobs
        SET final_loss = ?, artifact_version = ?, data_snapshot = ?, train_draws = ?
      WHERE job_uuid = ?`,
    [
      metrics.finalLoss,
      metrics.artifactVersion,
      metrics.dataSnapshot,
      metrics.trainDraws ?? null,
      jobUuid,
    ],
  );
}

export async function findRunningTrainJobForGame(gameCode: string): Promise<TrainJob | null> {
  const [rows] = await pool.query(
    `SELECT * FROM model_train_jobs
      WHERE game_code = ? AND status IN ('pending', 'running')
      ORDER BY id ASC LIMIT 1`,
    [gameCode],
  );
  const row = firstRow<TrainJobRow>(rows);
  return row ? rowToTrainJob(row) : null;
}

export async function listRunningTrainJobs(): Promise<TrainJob[]> {
  const [rows] = await pool.query(
    `SELECT * FROM model_train_jobs WHERE status IN ('pending', 'running') ORDER BY id ASC`,
    [],
  );
  return (rows as TrainJobRow[]).map(rowToTrainJob);
}

export async function listRecentTrainJobs(limit = 20): Promise<TrainJob[]> {
  const [rows] = await pool.query(
    `SELECT * FROM model_train_jobs ORDER BY started_at DESC, id DESC LIMIT ?`,
    [limit],
  );
  return (rows as TrainJobRow[]).map(rowToTrainJob);
}

/**
 * 某个彩种最近的训练任务（按开始时间倒序）。
 *
 * 前端「模型与训练记录」用它展示该彩种的训练历史 —— 用户能直接看到
 * 「训了几次、最后一次 loss 多少、用的数据到哪一期」。
 */
export async function listTrainJobsForGame(
  gameCode: string,
  limit = 10,
  db: Db = pool,
): Promise<TrainJob[]> {
  const [rows] = await db.query(
    `SELECT * FROM model_train_jobs
      WHERE game_code = ?
      ORDER BY started_at DESC, id DESC
      LIMIT ?`,
    [gameCode, limit],
  );
  return (rows as TrainJobRow[]).map(rowToTrainJob);
}

export interface TrainJobStats {
  total: number;
  running: number;
  done: number;
  failed: number;
}

export async function countTrainJobsByStatus(db: Db = pool): Promise<TrainJobStats> {
  const [rows] = await db.query(
    `SELECT status, count(*) AS n FROM model_train_jobs GROUP BY status`,
    [],
  );
  const stats: TrainJobStats = { total: 0, running: 0, done: 0, failed: 0 };
  for (const row of rows as Array<{ status: string; n: number | string }>) {
    const count = Number(row.n);
    stats.total += count;
    if (row.status === 'running' || row.status === 'pending') stats.running += count;
    else if (row.status === 'done') stats.done += count;
    else if (row.status === 'failed') stats.failed += count;
  }
  return stats;
}

export { randomUUID };

/**
 * 清理僵尸训练任务：进程已经不在了但状态还停在 running。
 *
 * 与采集任务的 watchdog 不同，训练任务由管理员在页面触发，后台调度器
 * 不参与，因此在打开训练页或查询状态时顺带做一次修复即可。
 * 只处理 running（pending 还没拿到 pid，不能凭 pid 判断死活）。
 */
export async function reapDeadTrainJobs(now = new Date()): Promise<number> {
  let reaped = 0;
  for (const job of await listRunningTrainJobs()) {
    if (job.status !== 'running') continue;
    if (job.pid !== null && pidAlive(job.pid)) continue;
    const [result] = await pool.query(
      `UPDATE model_train_jobs
          SET status = 'failed', finished_at = ?, error = 'watchdog: pid dead', exit_code = 1
        WHERE job_uuid = ? AND status = 'running'`,
      [toMySQLDatetime(now.toISOString()), job.jobUuid],
    );
    if ((result as { affectedRows?: number }).affectedRows === 1) reaped += 1;
  }
  return reaped;
}
