// LSTM 训练任务的数据层。
//
// 不复用 jobs 表：采集任务与训练任务的生命周期、单飞键、日志目录都不同，
// 混在一起会污染任务中心的筛选与回滚语义（回滚按 batch_id 删 draws，
// 训练任务没有 batch 概念），因此单独一张 model_train_jobs 表。

import { randomUUID } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pool, type Db } from '../db/client';
import { firstRow, toMySQLDatetime } from '../db/util';
import { pidAlive } from '../scheduler/pid-alive';
import { isTrainingProcess } from './process-guard';

export type TrainJobStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
export type TrainScope = 'single' | 'all';

export interface TrainJobOptions {
  epochs?: number;
  batchSize?: number;
  /** 触发来源：'manual' = 后台按钮，'scheduled' = 定时训练。 */
  trigger?: string;
  /** 触发它的训练计划代码（quick/daily/full…）。同时冗余写进 plan_code 列。 */
  planCode?: string;
  /**
   * 训练分区：缺省主号区；'special' = 特别号区（蓝球 / 后区 / 特别号）。
   * 两个分区是两份独立模型、两套版本历史。
   */
  zone?: 'main' | 'special';
}

export interface TrainJob {
  id: number;
  jobUuid: string;
  gameCode: string;
  scope: TrainScope;
  status: TrainJobStatus;
  triggerUserId: number | null;
  /** 开始时间（'YYYY-MM-DD HH:mm:ss' 墙上时间）。 */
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
  /** 触发它的训练计划代码；手工训练为 null。 */
  planCode: string | null;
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
  started_at: string | Date;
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
  plan_code: string | null;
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
    startedAt: toDateTimeString(row.started_at) ?? '',
    finishedAt: toDateTimeString(row.finished_at),
    pid: row.pid,
    logPath: row.log_path,
    exitCode: row.exit_code,
    error: row.error,
    options,
    finalLoss: loss !== null && Number.isFinite(loss) ? loss : null,
    artifactVersion: row.artifact_version,
    dataSnapshot: row.data_snapshot,
    trainDraws: draws !== null && Number.isFinite(draws) ? draws : null,
    planCode: row.plan_code ?? null,
  };
}

export async function insertTrainJob(job: TrainJobInsert): Promise<TrainJob> {
  await pool.query(
    `INSERT INTO model_train_jobs (
       job_uuid, game_code, scope, status,
       trigger_user_id, pid, log_path, exit_code, error, options, plan_code, started_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      job.jobUuid, job.gameCode, job.scope, job.status,
      job.triggerUserId, job.pid, job.logPath, null, null,
      JSON.stringify(job.options ?? {}),
      job.options?.planCode ?? null,
      // started_at 由**应用**写（本地时区的墙上时间），不用 MySQL 的
      // DEFAULT CURRENT_TIMESTAMP —— 后者用的是 **MySQL 服务器的时区**，
      // 与应用差着时区时，「今天训过」的判定会失效（每天 00:00–08:00
      // 那个窗口里永远判定成「没训过」→ 周计划反复重训同一个彩种）。
      toMySQLDatetime(new Date().toISOString()),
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
       job_uuid, game_code, scope, status, finished_at, started_at,
       log_path, exit_code, options, final_loss, artifact_version, data_snapshot, train_draws
     ) VALUES (?, ?, ?, 'done', ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    [
      job.jobUuid,
      job.gameCode,
      job.scope,
      // finished_at / started_at 都由**应用**写（本地时区的墙上时间）——
      // 与后台 spawn 的训练行保持同一时区，否则「今天训过」的判定会错。
      toMySQLDatetime(new Date().toISOString()),
      toMySQLDatetime(new Date().toISOString()),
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

/**
 * 训练任务刚建行、pid 还没写上时的宽限期（毫秒）。
 *
 * spawnTrain 是「插行(pending) → spawn 进程 → 回写 pid」三步，中间有个
 * 几百毫秒的窗口：此时 pid 还是 null，但进程其实已经起来了。
 * 宽限期内的 null-pid 行算「活着」—— 否则看门狗会把它当僵尸回收，
 * 串行闸门也会误判成「没人在训」而放行第二个训练。
 */
export const TRAIN_JOB_START_GRACE_MS = 60_000;

/**
 * MySQL 的 DATETIME 解析成毫秒时间戳。
 *
 * ⚠ mysql2 默认把 DATETIME 返回成 **Date 对象**（不是字符串），
 * 而 DATETIME 本身是**墙上时间**（无时区）—— Date 对象按本地时区构造，
 * 所以这里格式化回字符串再解析，得到的仍是同一个墙上时间。
 */
function parseMysqlDateTime(value: string | Date): number {
  if (value instanceof Date) return value.getTime();
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const ts = new Date(iso).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

/**
 * 把 mysql2 返回的 DATETIME 统一成 'YYYY-MM-DD HH:mm:ss' 字符串。
 *
 * 为什么要归一化：mysql2 默认给 Date 对象，而调用方（页面组件、格式化函数）
 * 都按字符串处理。类型上写 string、运行时是 Date 是个定时炸弹 ——
 * 这次就因为它把 `isTrainJobAlive` 的时间比较炸了（value.includes is not a function）。
 */
function toDateTimeString(value: string | Date | null): string | null {
  if (value === null || value === undefined) return null;
  if (!(value instanceof Date)) return value;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
    + ` ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}

/**
 * 训练日志多久没更新就判定为「卡死」（分钟）。
 *
 * 为什么看日志而不是看总时长：一次**合法**的训练可以很长 ——
 * 500 轮（MAX_EPOCHS）× 57 秒/轮 ≈ **7.9 小时**（纯 JS 后端）。
 * 用「跑满 6 小时就杀」会把正常的训练误杀（而且是跑了几小时之后才杀，
 * 最坏情况）。
 *
 * 阈值怎么定的：训练脚本**每轮写一行日志**（scripts/train-lstm.ts 的 onEpochEnd，
 * 早先每 10 轮才写 → 间隔 ≈ 9.5 分钟，机器慢 3 倍时就会被误杀）。
 * 按最坏的一轮时长算：
 *   · 原生后端约 19 秒/轮 → 30 分钟 ≈ 95 轮
 *   · 纯 JS 后端约 57 秒/轮 → 30 分钟 ≈ 31 轮
 * 取 **120 分钟**（纯 JS 下 ≈ 126 轮）—— 能容忍比参考机慢 4 倍的机器，
 * 而真正的卡死（NaN 空转、内存耗尽挂起、等 I/O）在 2 小时内必然现形。
 */
export const TRAIN_JOB_STALL_MINUTES = 120;

/**
 * 这个训练任务是不是「真的还在跑」。
 *
 * 判定口径被看门狗（src/lib/scheduler/tick.ts）、串行闸门
 * （src/lib/train/runner.ts）与页面自愈（reapDeadTrainJobs）共用 ——
 * 三处口径必须一致，否则会出现「看门狗认为它死了、闸门认为它还活着」
 * （或反过来）的诡异状态。
 *
 * 三个判据（任一不满足即视为「不在跑」）：
 *   1. 状态不是 running/pending → 早就结束了；
 *   2. **日志很久没更新** → 进程还活着但卡住了（见 TRAIN_JOB_STALL_MINUTES）；
 *   3. pid 不在了 → 进程没了（还没拿到 pid 的新行给 60 秒宽限期）。
 */
export function isTrainJobAlive(job: TrainJob, now: number = Date.now()): boolean {
  if (job.status !== 'running' && job.status !== 'pending') return false;
  const started = parseMysqlDateTime(job.startedAt);
  if (job.pid !== null) {
    // pid 还在但日志不动 → 卡死。这条同时兜住了「pid 被系统回收复用」：
    // 旧行里的 pid 指向别的进程，但日志不会长。
    const mtime = logMtime(job.logPath);
    if (mtime !== null && now - mtime > TRAIN_JOB_STALL_MINUTES * 60_000) return false;
    return pidAlive(job.pid);
  }
  // 还没拿到 pid 的新行：给宽限期，否则刚 spawn 的训练会被误判成死的
  return now - started < TRAIN_JOB_START_GRACE_MS;
}

/**
 * 训练日志的最后修改时间（毫秒）；文件不存在或读不到时返回 null。
 *
 * 读不到时**不**据此判死 —— 日志路径可能因为重装/清理而失效，
 * 那时只能退回「pid 活着就算活着」（宁可漏判卡死，也不误杀正常训练）。
 */
function logMtime(logPath: string): number | null {
  if (!logPath) return null;
  try {
    return statSync(logPath).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * 找出当前「真的在跑」的训练任务。
 *
 * 串行闸门用它做全局互斥：同一台服务器上同时只允许一个训练，
 * 否则 8 个 LSTM 会把 4 核 CPU 与内存打满（训练页本来也不支持并发）。
 */
export async function listActiveTrainJobs(now: number = Date.now()): Promise<TrainJob[]> {
  const jobs = await listRunningTrainJobs();
  return jobs.filter((job) => isTrainJobAlive(job, now));
}

/**
 * 某个训练计划今天已经跑过（跑过 = 已结束，成功或失败都算）的彩种。
 *
 * 串行训练靠它决定「下一个该训哪个彩种」：
 * 每次只训一个，训完等下一次调度 tick 再训下一个。
 *
 * 失败的也计入「跑过」—— 否则失败的那个彩种会被每分钟的 tick 无限重试。
 */
export async function listTrainPlanGamesRunToday(
  planCode: string,
  date: string,
): Promise<string[]> {
  const [rows] = await pool.query(
    `SELECT DISTINCT game_code FROM model_train_jobs
      WHERE plan_code = ?
        AND DATE(started_at) = ?
        AND status IN ('done', 'failed', 'cancelled')`,
    [planCode, date],
  );
  return (rows as Array<{ game_code: string }>).map((row) => row.game_code);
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
 * 从训练日志里摘一句人话出来。
 *
 * 为什么需要：训练进程是自己退出的（脚本拒绝、参数错、数据没了…）时，
 * 任务行的 error 字段会被看门狗写成「watchdog: pid dead」——
 * **真实原因被吃掉了**，管理员只能自己去翻日志。
 * 这里把日志里的关键行摘出来，一起写进 error，任务列表里一眼能看懂。
 *
 * 找不到日志 / 日志为空 → 返回 null（不编造原因）。
 */
export function summarizeTrainLog(logPath: string | null | undefined): string | null {
  if (!logPath) return null;
  const fromMain = summarizeLogText(logPath);
  if (fromMain !== null) return fromMain;
  // 主日志为空 → 看 stderr 旁路文件（runner 用 trainStderrPath 建的）：
  // 脚本在装 tee 之前就崩了（tsx 没装 / 模块解析失败 / 内存耗尽）时，
  // 只有那份副本里有原始报错。
  return summarizeLogText(stderrLogPath(logPath));
}

/**
 * `xxx.log` → `xxx.stderr.log`（训练子进程 stderr 的旁路副本）。
 *
 * runner.ts 建这份副本（spawn 时把 stderr 复制的文件描述符传下去），
 * summarizeTrainLog 与训练日志页在**主日志为空**时读它 ——
 * 脚本还没装 tee 就崩掉（tsx 没装 / 模块解析失败 / 内存耗尽）时，
 * 这是唯一能看到原始报错的地方。
 */
export function stderrLogPath(logPath: string): string {
  const LOG_SUFFIX = '.log';
  return logPath.endsWith(LOG_SUFFIX)
    ? `${logPath.slice(0, -LOG_SUFFIX.length)}.stderr.log`
    : `${logPath}.stderr.log`;
}

/** 读一个日志文件并摘出关键行；文件不存在 / 全空 → null（不编造原因）。 */
function summarizeLogText(filePath: string): string | null {
  try {
    const text = readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
    if (lines.length === 0) return null;
    // 取最后 3 行：只看最后一行常常只拿到「[!] 训练失败」这种没信息量的，
    // 真正的原因（拒绝训练 / 连不上库 / 参数错）在前几行。
    const picked = lines.slice(-3).join(' | ');
    return picked.length > 400 ? `${picked.slice(0, 400)}…` : picked;
  } catch {
    // 日志还没建 / 读不到 → 不编造原因
    return null;
  }
}

/**
 * 回收僵尸训练任务：进程已经不在了（**或卡死不退出**）但状态还停在 running。
 *
 * 与采集任务的 watchdog 不同，训练任务由管理员在页面触发，后台调度器
 * 不参与，因此在打开训练页或查询状态时顺带做一次修复即可。
 *
 * ⚠ 判定必须用 `isTrainJobAlive`（与看门狗、串行闸门同一个口径）。
 * 早先这里自己写了一套「pid 非空且活着就跳过，否则判死」——
 * 于是 **pid 还没回写的 running 行会被立刻误判为僵尸**（spawnTrain 是
 * 「插行(pending) → spawn → 回写 pid」三步，中间有个几百毫秒的窗口），
 * 管理员在训练刚起的几秒内打开训练页就会把它标成 failed，
 * 而训练进程其实已经在跑 → 闸门认为空闲 → 允许第二个训练并发启动。
 */
export async function reapDeadTrainJobs(now = new Date()): Promise<number> {
  const nowMs = now.getTime();
  let reaped = 0;
  for (const job of await listRunningTrainJobs()) {
    if (job.status !== 'running') continue;
    if (isTrainJobAlive(job, nowMs)) continue;
    // ⚠ **必须真的杀掉进程**。
    //
    // 早先只把状态改成 failed，进程还在跑 —— 于是一个卡死的训练继续吃 CPU，
    // 而串行闸门已经认为「没人在训」放行了第二个 → 两个 LSTM 抢 CPU/内存
    // （这正是闸门要防的事）。「状态」和「进程」必须一起处理。
    // ⚠ 但要先确认这个 pid 确实是「我们那个」训练进程 —— pid 可能被系统
    // 回收复用，误杀无辜进程在生产上是不能接受的事。
    if (job.pid !== null && isTrainingProcess(job.pid, job.jobUuid)) {
      killStuckTrainProcess(job.pid);
    } else if (job.pid !== null) {
      console.warn(
        `[train] pid ${job.pid} 不是任务 ${job.jobUuid} 的训练进程（pid 可能已被复用）—— 不杀。`,
      );
    }
    const [result] = await pool.query(
      `UPDATE model_train_jobs
          SET status = 'failed', finished_at = ?, error = ?, exit_code = 1
        WHERE job_uuid = ? AND status = 'running'`,
      [
        toMySQLDatetime(now.toISOString()),
        // 把日志里的真实原因一起带上 —— 只有「pid dead」的话，管理员
        // 根本不知道是脚本拒绝了、参数错了还是数据没了。
        `watchdog: 进程已退出${summarizeTrainLog(job.logPath) ? ` · ${summarizeTrainLog(job.logPath)}` : ''}`,
        job.jobUuid,
      ],
    );
    if ((result as { affectedRows?: number }).affectedRows === 1) reaped += 1;
  }
  return reaped;
}

/**
 * 结束一个卡死的训练进程。
 *
 * 用 spawnSync 而不是动态 import runner.ts —— runner 依赖 node:child_process，
 * 而 db.ts 是被 Edge/Node 两侧都 import 的底层模块，
 * 在这里拉进 runner 会把 spawn 的依赖树带进不需要它的地方。
 */
function killStuckTrainProcess(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch (error) {
    // 进程已经不在了（ESRCH）→ 不用管
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      console.error('[train] 结束卡死的训练进程失败：', error);
    }
  }
}
