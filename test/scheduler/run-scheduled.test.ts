import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import * as runner from '../../src/lib/jobs/runner';
import { SOURCES } from '../../src/lib/sources/registry';
import { runScheduledCollect } from '../../src/lib/scheduler/run-scheduled';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('runScheduledCollect', () => {
  it('遍历 SOURCES 去重后逐个 spawnCollect', async () => {
    const pool = getTestPool();
    const unique = [...new Set(SOURCES.map((s) => s.code))];
    const spy = vi.spyOn(runner, 'spawnCollect').mockImplementation(async (_db, o) => ({
      jobUuid: `j-${o.gameCode}`,
      batchId: 'b',
      pid: 1,
      logPath: '/x',
    }));
    const r = await runScheduledCollect(pool);
    expect(spy).toHaveBeenCalledTimes(unique.length);
    for (const call of spy.mock.calls) {
      expect(call[1]).toMatchObject({ scope: 'all', replay: false });
    }
    expect(r.jobUuids.length).toBe(unique.length);
    expect(r.skippedGames).toEqual([]);
  });

  it('spawnCollect 抛 JobRunningError → 该 game 进 skippedGames', async () => {
    const pool = getTestPool();
    let calls = 0;
    vi.spyOn(runner, 'spawnCollect').mockImplementation(async (_db, o) => {
      calls++;
      if (o.gameCode === 'ssq' && calls === 1) {
        throw new runner.JobRunningError('existing-uuid');
      }
      return { jobUuid: `j-${o.gameCode}`, batchId: 'b', pid: 1, logPath: '/x' };
    });
    const r = await runScheduledCollect(pool);
    expect(r.skippedGames).toContain('ssq');
    expect(r.jobUuids.length).toBeGreaterThan(0);
  });

  it('其他错误向上抛', async () => {
    const pool = getTestPool();
    vi.spyOn(runner, 'spawnCollect').mockRejectedValue(new Error('disk full'));
    await expect(runScheduledCollect(pool)).rejects.toThrow('disk full');
  });
});