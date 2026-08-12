import type { Db } from '../db/client';
import { spawnCollect, JobRunningError } from '../jobs/runner';
import { SOURCES } from '../sources/registry';

export interface RunScheduledResult {
  jobUuids: string[];
  skippedGames: string[];
}

export async function runScheduledCollect(
  db: Db,
  opts: { triggerUserId?: number | null } = {},
): Promise<RunScheduledResult> {
  const jobUuids: string[] = [];
  const skippedGames: string[] = [];
  const triggerUserId = opts.triggerUserId ?? null;
  const seen = new Set<string>();
  for (const source of SOURCES) {
    if (seen.has(source.code)) continue;
    seen.add(source.code);
    try {
      const { jobUuid } = await spawnCollect(db, {
        gameCode: source.code,
        scope: 'all',
        triggerUserId,
        replay: false,
      });
      jobUuids.push(jobUuid);
    } catch (e) {
      if (e instanceof JobRunningError) {
        skippedGames.push(source.code);
        continue;
      }
      throw e;
    }
  }
  return { jobUuids, skippedGames };
}