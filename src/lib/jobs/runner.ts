import { spawn, type ChildProcess, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import { join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Db } from '../db/client';
import { findRunningJobForGame, insertJob, updateJobStatus, randomUUID } from './db';

export interface SpawnOptions {
  gameCode: string;
  scope: 'single' | 'all';
  triggerUserId: number | null;
  replay?: boolean;
}

export interface SpawnResult {
  jobUuid: string;
  batchId: string;
  pid: number | null;
  logPath: string;
}

const COLLECT_TS = join(process.cwd(), 'src', 'scripts', 'collect.ts');

export class JobRunningError extends Error {
  constructor(public readonly existingJobUuid: string) {
    super(`job #${existingJobUuid} 正在跑`);
  }
}

export function spawnCollect(db: Db, opts: SpawnOptions): SpawnResult {
  const existing = findRunningJobForGame(db, opts.gameCode);
  if (existing) throw new JobRunningError(existing.jobUuid);

  const jobUuid = randomUUID();
  const batchId = randomUUID();
  const logPath = join('data', 'raw', opts.gameCode, '.log', `${batchId}.log`);

  insertJob(db, {
    jobUuid,
    gameCode: opts.gameCode,
    scope: opts.scope,
    batchId,
    status: 'pending',
    triggerUserId: opts.triggerUserId,
    finishedAt: null,
    pid: null,
    logPath,
    exitCode: null,
    error: null,
    options: { replay: opts.replay ?? false },
  });

  mkdirSync(dirname(logPath), { recursive: true });

  const args = [
    'tsx', COLLECT_TS,
    `--game=${opts.gameCode}`,
    `--batch-id=${batchId}`,
    `--log-file=${logPath}`,
    `--job-id=${jobUuid}`,
    `--db=${process.env.LOTTERY_DB ?? 'data/lottery.db'}`,
  ];
  if (opts.replay) args.push('--replay');

  const spawnOpts: NodeSpawnOptions = {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: process.cwd(),
    env: process.env,
  };
  const child: ChildProcess = spawn('npx', args, spawnOpts);

  updateJobStatus(db, jobUuid, { status: 'running', pid: child.pid ?? null });
  child.unref();

  return { jobUuid, batchId, pid: child.pid ?? null, logPath };
}

export function cancelByPid(pid: number): boolean {
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}