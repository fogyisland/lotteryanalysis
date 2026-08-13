import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tx, pool, type Db } from '../db/client';
import { toMySQLDatetime } from '../db/util';
import { getJob, updateJobStatus } from './db';

export class UnknownJobError extends Error {
  constructor(public readonly jobUuid: string) {
    super(`未知 job：${jobUuid}`);
  }
}

export class NoBatchError extends Error {
  constructor(public readonly jobUuid: string) {
    super(`job ${jobUuid} 无 batch_id（legacy job 不可回滚）`);
  }
}

export async function rollbackJob(db: Db, jobUuid: string): Promise<{ deletedDraws: number }> {
  const job = await getJob(db, jobUuid);
  if (!job) throw new UnknownJobError(jobUuid);
  if (!job.batchId) throw new NoBatchError(jobUuid);

  let deletedDraws = 0;
  await tx(async (conn) => {
    const [info] = await conn.query(
      `DELETE FROM draws WHERE game_code = ? AND batch_id = ?`,
      [job.gameCode, job.batchId],
    );
    deletedDraws = Number((info as { affectedRows: number }).affectedRows);
    await updateJobStatus(pool, jobUuid, {
      status: 'rolled_back',
      finishedAt: toMySQLDatetime(new Date().toISOString()),
    });
  });

  const rawDir = join('data', 'raw', job.gameCode, job.batchId);
  if (existsSync(rawDir)) {
    rmSync(rawDir, { recursive: true, force: true });
  }
  const logFile = job.logPath;
  if (existsSync(logFile)) {
    rmSync(logFile, { force: true });
  }

  return { deletedDraws };
}