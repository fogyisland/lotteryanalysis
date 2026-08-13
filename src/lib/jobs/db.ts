import { randomUUID } from 'node:crypto';
import { pool } from '../db/client';
import { firstRow } from '../db/util';

export type JobStatus =
  | 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'rolled_back';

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
  options: { replay?: boolean };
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
  options: { replay?: boolean };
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
    options: options as { replay?: boolean },
  };
}

const COLUMN_MAP: Record<keyof JobStatusUpdate, string> = {
  status: 'status',
  finishedAt: 'finished_at',
  pid: 'pid',
  exitCode: 'exit_code',
  error: 'error',
};

export async function insertJob(job: JobInsert): Promise<Job> {
  await pool.query(
    `INSERT INTO jobs (
       job_uuid, game_code, scope, batch_id, status,
       trigger_user_id, finished_at, pid, log_path,
       exit_code, error, options
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      job.jobUuid, job.gameCode, job.scope, job.batchId, job.status,
      job.triggerUserId, job.finishedAt, job.pid, job.logPath,
      job.exitCode, job.error, JSON.stringify(job.options ?? {}),
    ],
  );
  const fetched = await getJob(job.jobUuid);
  if (!fetched) throw new Error('insertJob succeeded but getJob returned null');
  return fetched;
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
    `SELECT * FROM jobs WHERE game_code = ? AND status = 'running' LIMIT 1`,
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

export { randomUUID };