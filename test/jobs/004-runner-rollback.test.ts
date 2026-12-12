import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cp from 'node:child_process';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import { spawnCollect, cancelByPid } from '../../src/lib/jobs/runner.js';
import { rollbackJob } from '../../src/lib/jobs/rollback.js';
import { getJob, insertJob, updateJobStatus } from '../../src/lib/jobs/db.js';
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

  beforeEach(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'runner-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    const pool = getTestPool();
    await truncateAllTables(pool);
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    // jobs.trigger_user_id has a FK to users.id — provide one for spawn tests
    await pool.query(`INSERT INTO users (id, email, password_hash) VALUES (1, 'a@b', 'x')`);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('spawnCollect 写 jobs 行（status=running, pid 来自 mock）', async () => {
    const pool = getTestPool();
    const fakeChild = { pid: 99999, unref: () => {} } as unknown as cp.ChildProcess;
    vi.mocked(cp.spawn).mockReturnValue(fakeChild);

    // 放一个假的 tsx CLI，让 spawn-tool 走「直接 spawn node」那条路
    //（真实环境里 node_modules/tsx 是装好的）。
    const cliDir = join(tmp, 'node_modules', 'tsx', 'dist');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(join(cliDir, 'cli.mjs'), '// fake tsx cli\n');

    const result = await spawnCollect({ gameCode: 'ssq', scope: 'single', triggerUserId: 1 });
    expect(cp.spawn).toHaveBeenCalledOnce();
    const [cmd, args, opts] = vi.mocked(cp.spawn).mock.calls[0]!;
    // 直接 spawn node + tsx CLI：不经 npx、不经 shell ——
    // Windows 上 shell 派生的控制台窗口（windowsHide 管不住）正是弹窗的来源。
    expect(cmd).toBe(process.execPath);
    expect((opts as cp.SpawnOptions).shell).toBeUndefined();
    expect((opts as cp.SpawnOptions).windowsHide).toBe(true);
    expect(args).toEqual(expect.arrayContaining([
      expect.stringContaining(join('node_modules', 'tsx', 'dist', 'cli.mjs')),
      expect.stringContaining('collect.ts'),
      '--game=ssq', expect.stringMatching(/^--batch-id=/),
      expect.stringMatching(/^--log-file=/),
      '--job-id=' + result.jobUuid,
    ]));
    expect((opts as cp.SpawnOptions).detached).toBe(true);

    const job = (await getJob(result.jobUuid))!;
    expect(job.status).toBe('running');
    expect(job.pid).toBe(99999);
    expect(job.gameCode).toBe('ssq');
    expect(job.scope).toBe('single');
    expect(job.batchId).toBe(result.batchId);
    expect(result.pid).toBe(99999);
    expect(result.logPath).toMatch(/data[\\/]raw[\\/]ssq[\\/]\.log[\\/].+\.log$/);
  });

  it('默认模式传 --recent（按后台设置），不带 --full', async () => {
    const fakeChild = { pid: 99998, unref: () => {} } as unknown as cp.ChildProcess;
    vi.mocked(cp.spawn).mockReturnValue(fakeChild);

    await spawnCollect({ gameCode: 'ssq', scope: 'single', triggerUserId: 1 });
    const args = vi.mocked(cp.spawn).mock.calls[0]![1] as string[];
    expect(args.some((a) => a.startsWith('--recent='))).toBe(true);
    expect(args).not.toContain('--full');
  });

  it('full=true 传 --full 且不带 --recent，并记录到 jobs.options', async () => {
    const fakeChild = { pid: 99997, unref: () => {} } as unknown as cp.ChildProcess;
    vi.mocked(cp.spawn).mockReturnValue(fakeChild);

    const result = await spawnCollect({
      gameCode: 'ssq', scope: 'single', triggerUserId: 1, full: true,
    });
    const args = vi.mocked(cp.spawn).mock.calls[0]![1] as string[];
    expect(args).toContain('--full');
    expect(args.some((a) => a.startsWith('--recent='))).toBe(false);

    const job = (await getJob(result.jobUuid))!;
    expect(job.options.full).toBe(true);
  });

  it('spawnCollect 同 game 已有 running 时抛错', async () => {
    const pool = getTestPool();
    await insertJob({
      jobUuid: 'existing', gameCode: 'ssq', scope: 'single', batchId: 'b-old',
      status: 'running', triggerUserId: null, finishedAt: null, pid: 1,
      logPath: '/x', exitCode: null, error: null, options: {},
    });
    vi.mocked(cp.spawn).mockReturnValue({ pid: 2, unref: () => {} } as unknown as cp.ChildProcess);
    await expect(spawnCollect({ gameCode: 'ssq', scope: 'single', triggerUserId: null }))
      .rejects.toThrow(/running|正在跑/);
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

  beforeEach(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'rollback-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    const pool = getTestPool();
    await truncateAllTables(pool);
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('rollbackJob 删 draws WHERE batch_id + 删 raw 目录 + jobs.status=rolled_back', async () => {
    const pool = getTestPool();
    await upsertDraws([draw(), draw({ issue: '2026002' }), draw({ issue: '2026003' })], 'b-rollback');
    const rawDir = join('data', 'raw', 'ssq', 'b-rollback');
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, 'fake.json'), '{}');

    await insertJob({
      jobUuid: 'job-rb', gameCode: 'ssq', scope: 'single', batchId: 'b-rollback',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: 'network', options: {},
    });

    const { deletedDraws } = await rollbackJob('job-rb');
    expect(deletedDraws).toBe(3);
    expect(existsSync(rawDir)).toBe(false);
    const job = (await getJob('job-rb'))!;
    expect(job.status).toBe('rolled_back');
    expect(((job.finishedAt as unknown) instanceof Date ? (job.finishedAt as unknown as Date).toISOString() : String(job.finishedAt))).toMatch(/^\d{4}-\d{2}-\d{2}/);

    const [rows] = await pool.query(
      `SELECT count(*) c FROM draws WHERE batch_id='b-rollback'`,
    ) as [Array<{ c: number }>, unknown];
    expect(rows[0]!.c).toBe(0);
  });

  it('rollbackJob raw 目录不存在时 noop（仅删 DB）', async () => {
    const pool = getTestPool();
    await upsertDraws([draw()], 'b-nofiles');
    await insertJob({
      jobUuid: 'job-nf', gameCode: 'ssq', scope: 'single', batchId: 'b-nofiles',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: null, options: {},
    });
    await expect(rollbackJob('job-nf')).resolves.toBeDefined();
    expect((await getJob('job-nf'))!.status).toBe('rolled_back');
  });

  it('rollbackJob 不存在的 jobUuid 抛错', async () => {
    const pool = getTestPool();
    await expect(rollbackJob('no-such')).rejects.toThrow();
  });
});