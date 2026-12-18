import { randomUUID } from 'node:crypto';
import { pool, tx, type Db } from '../db/client';
import { firstRow, toMySQLDatetime } from '../db/util';

export type JobStatus =
  | 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'rolled_back';

/** jobs.options 的 JSON 结构；新增字段需保持向后兼容（老行没有这些键）。 */
export interface JobOptions {
  replay?: boolean;
  /** 全量历史：跳过「最近 N 期」限制，对应 collect.ts 的 --full */
  full?: boolean;
  /** 触发来源标记，'manual' 表示手动/API 触发（区别于每日调度）。 */
  trigger?: string;
}

export interface Job {
  id: number;
  jobUuid: string;
  gameCode: string;
  scope: 'single' | 'all';
  batchId: string;
  status: JobStatus;
  triggerUserId: number | null;
  startedAt: string;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: JobOptions;
}

export interface JobInsert {
  jobUuid: string;
  gameCode: string;
  scope: 'single' | 'all';
  batchId: string;
  status: JobStatus;
  triggerUserId: number | null;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: JobOptions;
}

export interface JobStatusUpdate {
  status?: JobStatus;
  finishedAt?: string | null;
  pid?: number | null;
  exitCode?: number | null;
  error?: string | null;
}

interface JobRow {
  id: number;
  job_uuid: string;
  game_code: string;
  scope: string;
  batch_id: string;
  status: string;
  trigger_user_id: number | null;
  started_at: string;
  finished_at: string | null;
  pid: number | null;
  log_path: string;
  exit_code: number | null;
  error: string | null;
  options: string;
}

function rowToJob(r: JobRow): Job {
  let options: Record<string, unknown> = {};
  try {
    options = r.options ? (JSON.parse(r.options) as Record<string, unknown>) : {};
  } catch {
    // Malformed JSON: don't crash on read — surface the row without options
    // so callers can still see status/logPath/etc.
    options = {};
  }
  return {
    id: r.id,
    jobUuid: r.job_uuid,
    gameCode: r.game_code,
    scope: r.scope as 'single' | 'all',
    batchId: r.batch_id,
    status: r.status as JobStatus,
    triggerUserId: r.trigger_user_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    pid: r.pid,
    logPath: r.log_path,
    exitCode: r.exit_code,
    error: r.error,
    options: options as JobOptions,
  };
}

const COLUMN_MAP: Record<keyof JobStatusUpdate, string> = {
  status: 'status',
  finishedAt: 'finished_at',
  pid: 'pid',
  exitCode: 'exit_code',
  error: 'error',
};

const JOB_INSERT_SQL = `INSERT INTO jobs (
       job_uuid, game_code, scope, batch_id, status,
       trigger_user_id, finished_at, pid, log_path,
       exit_code, error, options, started_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function jobInsertParams(job: JobInsert): Array<string | number | null> {
  return [
    job.jobUuid, job.gameCode, job.scope, job.batchId, job.status,
    job.triggerUserId, job.finishedAt, job.pid, job.logPath,
    job.exitCode, job.error, JSON.stringify(job.options ?? {}),
    // started_at 也由**应用**写（本地时区的墙上时间）。
    //
    // 为什么不能留给 MySQL 的 DEFAULT CURRENT_TIMESTAMP：那用的是
    // **MySQL 服务器的时区**，而 finished_at 是应用写的本地时间 ——
    // 两者不同步时，后台「耗时」列（started_at 与 finished_at 相减）
    // 会整体偏一个时区差（容器 +08、MySQL UTC → 每个任务多显示 8 小时），
    // 保留期清理的阈值也跟着偏。整张表统一用应用本地时区。
    toMySQLDatetime(new Date().toISOString()),
  ];
}

export async function insertJob(job: JobInsert): Promise<Job> {
  await pool.query(JOB_INSERT_SQL, jobInsertParams(job));
  const fetched = await getJob(job.jobUuid);
  if (!fetched) throw new Error('insertJob succeeded but getJob returned null');
  return fetched;
}

/**
 * 「同一彩种同时只允许一个未结束的任务」—— 检查与插入必须**原子**。
 *
 * 早先是 `findRunningJobForGame` + `insertJob` 两条独立语句：后台按钮、MCP
 * 触发与调度 tick 撞在一起时，两边都能通过检查 → 同一彩种起两个采集进程。
 *
 * 做法：在事务里先 `SELECT … FOR UPDATE` 锁住 games 表里该彩种那一行
 * （它是一切任务的父行，锁住它就把**同一彩种**的并发触发串行化了；不同彩种
 * 互不影响），再检查 + 插入。第二个并发请求会等锁释放，然后看到刚插入的
 * 任务 → 返回 null。
 *
 * ⚠ games 行不存在时锁不住任何东西（不存在的行没有行锁）—— 生产里 games
 * 每次启动都会 seed，这个前提成立；真缺了也只是退回「可能重复触发」。
 *
 * @returns 插入成功返回新任务；已有未结束任务时返回 null（调用方去查是哪个）。
 */
export async function insertJobIfNoneRunning(job: JobInsert): Promise<Job | null> {
  return tx(async (conn) => {
    await conn.query('SELECT code FROM games WHERE code = ? FOR UPDATE', [job.gameCode]);
    const [running] = await conn.query(
      `SELECT job_uuid FROM jobs
        WHERE game_code = ? AND status IN ('pending', 'running') LIMIT 1`,
      [job.gameCode],
    );
    if (firstRow<{ job_uuid: string }>(running)) return null;

    await conn.query(JOB_INSERT_SQL, jobInsertParams(job));
    const [fetched] = await conn.query('SELECT * FROM jobs WHERE job_uuid = ?', [job.jobUuid]);
    const row = firstRow<JobRow>(fetched);
    if (!row) throw new Error('insertJobIfNoneRunning: 插入成功但读不回刚写入的任务行');
    return rowToJob(row);
  });
}

export async function updateJobStatus(
  jobUuid: string, fields: JobStatusUpdate,
): Promise<void> {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(`${COLUMN_MAP[k as keyof JobStatusUpdate]} = ?`);
    args.push(v as string | number | null);
  }
  if (sets.length === 0) return;
  args.push(jobUuid);
  await pool.query(`UPDATE jobs SET ${sets.join(', ')} WHERE job_uuid = ?`, args);
}

export async function getJob(jobUuid: string): Promise<Job | null> {
  const [rows] = await pool.query(
    `SELECT * FROM jobs WHERE job_uuid = ?`,
    [jobUuid],
  );
  const row = firstRow<JobRow>(rows);
  return row ? rowToJob(row) : null;
}

export async function findRunningJobForGame(gameCode: string): Promise<Job | null> {
  const [rows] = await pool.query(
    `SELECT * FROM jobs WHERE game_code = ? AND status IN ('pending', 'running') LIMIT 1`,
    [gameCode],
  );
  const row = firstRow<JobRow>(rows);
  return row ? rowToJob(row) : null;
}

export async function listRecentJobs(limit = 20): Promise<Job[]> {
  const [rows] = await pool.query(
    `SELECT * FROM jobs ORDER BY started_at DESC LIMIT ?`,
    [limit],
  );
  return (rows as JobRow[]).map(rowToJob);
}

export async function getJobDrawCount(batchId: string, gameCode: string): Promise<number> {
  const [rows] = await pool.query(
    `SELECT count(*) AS c FROM draws WHERE game_code = ? AND batch_id = ?`,
    [gameCode, batchId],
  );
  return firstRow<{ c: number }>(rows)?.c ?? 0;
}

export async function listRunningJobs(): Promise<Job[]> {
  const [rows] = await pool.query(
    `SELECT * FROM jobs WHERE status = 'running' ORDER BY started_at ASC`,
    [],
  );
  return (rows as JobRow[]).map(rowToJob);
}

export interface JobStatusCount {
  status: JobStatus;
  count: number;
}

/** 后台任务中心的统计条：按状态分组计数。 */
export async function countJobsByStatus(): Promise<JobStatusCount[]> {
  const [rows] = await pool.query(
    `SELECT status, count(*) AS count FROM jobs GROUP BY status`,
    [],
  );
  return (rows as Array<{ status: string; count: number }>).map((row) => ({
    status: row.status as JobStatus,
    count: Number(row.count),
  }));
}

export interface JobListQuery {
  gameCode?: string;
  /** 状态筛选；空数组/undefined 表示全部 */
  statuses?: JobStatus[];
  /** YYYY-MM-DD（含） */
  from?: string;
  /** YYYY-MM-DD（含） */
  to?: string;
  limit?: number;
  offset?: number;
}

function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00`);
  if (Number.isNaN(date.getTime())) return ymd;
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 任务列表查询（服务端筛选 + 分页）。`includeStatus` 控制是否应用状态条件，
 * 便于任务中心同时展示「当前筛选下的总数」与「各状态计数」。
 */
function buildJobWhere(
  query: JobListQuery,
  includeStatus: boolean,
): { sql: string; args: Array<string | number> } {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (query.gameCode) {
    where.push('game_code = ?');
    args.push(query.gameCode);
  }
  if (includeStatus && query.statuses && query.statuses.length > 0) {
    where.push(`status IN (${query.statuses.map(() => '?').join(', ')})`);
    args.push(...query.statuses);
  }
  if (query.from) {
    where.push('started_at >= ?');
    args.push(`${query.from} 00:00:00`);
  }
  if (query.to) {
    where.push('started_at < ?');
    args.push(`${addDays(query.to, 1)} 00:00:00`);
  }
  return { sql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '', args };
}

export async function queryJobs(
  db: Db,
  query: JobListQuery = {},
): Promise<{ jobs: Job[]; total: number }> {
  const where = buildJobWhere(query, true);
  const limit = Math.max(1, Math.min(query.limit ?? 50, 200));
  const offset = Math.max(0, query.offset ?? 0);

  const [countRows] = await db.query(
    `SELECT count(*) AS n FROM jobs ${where.sql}`,
    where.args,
  );
  const total = Number((countRows as Array<{ n: number | string }>)[0]?.n ?? 0);

  const [rows] = await db.query(
    `SELECT * FROM jobs ${where.sql} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...where.args, limit, offset],
  );
  return { jobs: (rows as JobRow[]).map(rowToJob), total };
}

export async function queryJobStatusCounts(
  db: Db,
  query: JobListQuery = {},
): Promise<JobStatusCount[]> {
  const where = buildJobWhere(query, false);
  const [rows] = await db.query(
    `SELECT status, count(*) AS count FROM jobs ${where.sql} GROUP BY status`,
    where.args,
  );
  return (rows as Array<{ status: string; count: number | string }>).map((row) => ({
    status: row.status as JobStatus,
    count: Number(row.count),
  }));
}

/**
 * 清理历史任务行。只清理「已结束且结束时间早于 N 天前」的记录，
 * 运行中/待运行的任务永远保留，避免误删正在写入的日志归属。
 *
 * ⚠ 阈值用**应用算出来的时间**，不用 MySQL 的 `NOW()`：
 * finished_at 是应用写的**本地时区**墙上时间，而 NOW() 用的是
 * **MySQL 服务器的时区** —— 两者不同步时（容器 +08、MySQL UTC）
 * 清理阈值会偏掉一个时区差（8 小时）。
 */
export async function deleteFinishedJobs(olderThanDays = 7): Promise<number> {
  const threshold = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
  const [result] = await pool.query(
    `DELETE FROM jobs
      WHERE status IN ('done', 'failed', 'cancelled', 'rolled_back')
        AND finished_at IS NOT NULL
        AND finished_at < ?`,
    [toMySQLDatetime(threshold.toISOString())],
  );
  return (result as { affectedRows?: number }).affectedRows ?? 0;
}

export { randomUUID };