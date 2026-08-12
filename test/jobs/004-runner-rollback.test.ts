import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cp from 'node:child_process';
import { openDb } from '../../src/lib/db/client.js';
import type { Db } from '../../src/lib/db/client.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import { spawnCollect, cancelByPid } from '../../src/lib/jobs/runner.js';
import { rollbackJob } from '../../src/lib/jobs/rollback.js';
import { getJob, insertJob } from '../../src/lib/jobs/db.js';
import type { NormalizedDraw } from '../../src/lib/sources/types.js';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof cp>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn(),
  };
});

const draw = (overrides: Partial<NormalizedDraw> = {}): NormalizedDraw => ({
  gameCode: 'ssq',
  issue: '2026001',
  drawDate: '2026-01-01',
  numbersMain: ['01'], numbersSpecial: ['02'],
  salesAmount: null, poolAmount: null,
  prizeTiers: [], winnerRegions: [], sourceRef: null,
  ...overrides,
});

describe('spawnCollect (mock child_process.spawn)', () => {
  let originalCwd: string;
  let tmp: string;
  let db: Db;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'runner-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    // jobs.trigger_user_id has a FK to users.id — provide one for spawn tests
    db.prepare(`INSERT INTO users (id, email, password_hash) VALUES (1, 'a@b', 'x')`).run();
  });

  afterEach(() => {
    db.close();
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('spawnCollect 写 jobs 行（status=running, pid 来自 mock）', () => {
    const fakeChild = { pid: 99999, unref: () => {} } as unknown as cp.ChildProcess;
    vi.mocked(cp.spawn).mockReturnValue(fakeChild);

    const result = spawnCollect(db, { gameCode: 'ssq', scope: 'single', triggerUserId: 1 });
    expect(cp.spawn).toHaveBeenCalledOnce();
    const [cmd, args, opts] = vi.mocked(cp.spawn).mock.calls[0]!;
    expect(cmd).toBe('npx');
    expect(args).toEqual(expect.arrayContaining([
      'tsx', expect.stringContaining('collect.ts'),
      '--game=ssq', expect.stringMatching(/^--batch-id=/),
      expect.stringMatching(/^--log-file=/),
      '--job-id=' + result.jobUuid,
    ]));
    expect((opts as cp.SpawnOptions).detached).toBe(true);

    const job = getJob(db, result.jobUuid)!;
    expect(job.status).toBe('running');
    expect(job.pid).toBe(99999);
    expect(job.gameCode).toBe('ssq');
    expect(job.scope).toBe('single');
    expect(job.batchId).toBe(result.batchId);
    expect(result.pid).toBe(99999);
    expect(result.logPath).toMatch(/data[\\/]raw[\\/]ssq[\\/]\.log[\\/].+\.log$/);
  });

  it('spawnCollect 同 game 已有 running 时抛错', () => {
    insertJob(db, {
      jobUuid: 'existing', gameCode: 'ssq', scope: 'single', batchId: 'b-old',
      status: 'running', triggerUserId: null, finishedAt: null, pid: 1,
      logPath: '/x', exitCode: null, error: null, options: {},
    });
    vi.mocked(cp.spawn).mockReturnValue({ pid: 2, unref: () => {} } as unknown as cp.ChildProcess);
    expect(() => spawnCollect(db, { gameCode: 'ssq', scope: 'single', triggerUserId: null }))
      .toThrow(/running|正在跑/);
    expect(cp.spawn).not.toHaveBeenCalled();
  });

  it('cancelByPid 调 process.kill(pid, SIGTERM)', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const ok = cancelByPid(12345);
    expect(ok).toBe(true);
    expect(kill).toHaveBeenCalledWith(12345, 'SIGTERM');
  });
});

describe('rollbackJob', () => {
  let originalCwd: string;
  let tmp: string;
  let db: Db;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'rollback-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  afterEach(() => {
    db.close();
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('rollbackJob 删 draws WHERE batch_id + 删 raw 目录 + jobs.status=rolled_back', () => {
    upsertDraws(db, [draw(), draw({ issue: '2026002' }), draw({ issue: '2026003' })], 'b-rollback');
    const rawDir = join('data', 'raw', 'ssq', 'b-rollback');
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, 'fake.json'), '{}');

    insertJob(db, {
      jobUuid: 'job-rb', gameCode: 'ssq', scope: 'single', batchId: 'b-rollback',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: 'network', options: {},
    });

    const { deletedDraws } = rollbackJob(db, 'job-rb');
    expect(deletedDraws).toBe(3);
    expect(existsSync(rawDir)).toBe(false);
    const job = getJob(db, 'job-rb')!;
    expect(job.status).toBe('rolled_back');
    expect(job.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);

    const remaining = db.prepare(`SELECT count(*) c FROM draws WHERE batch_id='b-rollback'`).get() as { c: number };
    expect(remaining.c).toBe(0);
  });

  it('rollbackJob raw 目录不存在时 noop（仅删 DB）', () => {
    upsertDraws(db, [draw()], 'b-nofiles');
    insertJob(db, {
      jobUuid: 'job-nf', gameCode: 'ssq', scope: 'single', batchId: 'b-nofiles',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: null, options: {},
    });
    expect(() => rollbackJob(db, 'job-nf')).not.toThrow();
    expect(getJob(db, 'job-nf')!.status).toBe('rolled_back');
  });

  it('rollbackJob 不存在的 jobUuid 抛错', () => {
    expect(() => rollbackJob(db, 'no-such')).toThrow();
  });
});