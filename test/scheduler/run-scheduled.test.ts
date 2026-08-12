import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import * as runner from '../../src/lib/jobs/runner';
import { SOURCES } from '../../src/lib/sources/registry';
import { runScheduledCollect } from '../../src/lib/scheduler/run-scheduled';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'run-sched-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('runScheduledCollect', () => {
  it('遍历 SOURCES 去重后逐个 spawnCollect', async () => {
    const unique = [...new Set(SOURCES.map((s) => s.code))];
    const spy = vi.spyOn(runner, 'spawnCollect').mockImplementation((_, opts) => ({
      jobUuid: `j-${opts.gameCode}`,
      batchId: 'b',
      pid: 1,
      logPath: '/x',
    }));
    const r = await runScheduledCollect(db);
    expect(spy).toHaveBeenCalledTimes(unique.length);
    for (const call of spy.mock.calls) {
      expect(call[1]).toMatchObject({ scope: 'all', replay: false });
    }
    expect(r.jobUuids.length).toBe(unique.length);
    expect(r.skippedGames).toEqual([]);
  });

  it('spawnCollect 抛 JobRunningError → 该 game 进 skippedGames', async () => {
    let calls = 0;
    vi.spyOn(runner, 'spawnCollect').mockImplementation((_db, opts) => {
      calls++;
      if (opts.gameCode === 'ssq' && calls === 1) {
        throw new runner.JobRunningError('existing-uuid');
      }
      return { jobUuid: `j-${opts.gameCode}`, batchId: 'b', pid: 1, logPath: '/x' };
    });
    const r = await runScheduledCollect(db);
    expect(r.skippedGames).toContain('ssq');
    expect(r.jobUuids.length).toBeGreaterThan(0);
  });

  it('其他错误向上抛', async () => {
    vi.spyOn(runner, 'spawnCollect').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(runScheduledCollect(db)).rejects.toThrow('disk full');
  });
});