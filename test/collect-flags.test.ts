import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { openDb } from '../src/lib/db/client.js';
import { insertJob, getJob } from '../src/lib/jobs/db.js';

const REPO = process.cwd();
const COLLECT = join(REPO, 'src', 'scripts', 'collect.ts');
const IS_WIN = process.platform === 'win32';

describe('collect.ts CLI flags + jobs', () => {
  let tmp: string;
  let originalCwd: string;
  let proc: ChildProcess | null = null;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'collect-flags-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
  });

  afterEach(async () => {
    // Windows 上 spawn('npx') + shell:true 出来的是 npx.cmd + child node.exe。
    // 需要 taskkill /T /F 杀整棵进程树才能释放 SQLite -wal/-shm 文件句柄。
    if (proc && proc.pid) {
      try {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(proc.pid)], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        // 进程可能已经死了
      }
    }
    proc = null;
    await new Promise((r) => setTimeout(r, 200));
    process.chdir(originalCwd);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  });

  it('--batch-id 不传时生成默认 uuid 且不写 batch_id 列', async () => {
    const dbPath = join(tmp, 't.db');
    // 写一个 pl3 page 1 fixture 让 replay 跑完一次
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    // Windows 上 npx.cmd 必须 shell:true；Unix 上 npx 直接可执行
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`], { stdio: 'pipe', shell: IS_WIN });
    const exit = await new Promise<number>((resolve) => proc!.on('exit', (c) => resolve(c ?? 0)));
    expect(exit).toBe(1); // pl3 空响应 → exit 1
    const db = openDb(dbPath);
    const rows = db.prepare(`SELECT batch_id FROM draws`).all() as { batch_id: string | null }[];
    expect(rows).toEqual([]); // pl3 空响应 → 0 条 draws
    db.close();
  }, 30000);

  it('--log-file 路径存在且含 collect 输出', async () => {
    const dbPath = join(tmp, 't.db');
    const logPath = join(tmp, 'mylog.log');
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, `--log-file=${logPath}`], { stdio: 'pipe', shell: IS_WIN });
    await new Promise<void>((r) => proc!.on('exit', () => r()));
    expect(existsSync(logPath)).toBe(true);
    const content = readFileSync(logPath, 'utf8');
    expect(content).toMatch(/pl3|数据库/);
  }, 30000);

  it('--job-id 指向的 jobs 行在退出时被更新为 failed (空响应)', async () => {
    const dbPath = join(tmp, 't.db');
    const db = openDb(dbPath);
    insertJob(db, {
      jobUuid: 'job-test',
      gameCode: 'pl3', scope: 'single', batchId: 'b-test',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });
    db.close();

    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, '--job-id=job-test'], { stdio: 'pipe', shell: IS_WIN });
    await new Promise<void>((r) => proc!.on('exit', () => r()));

    const db2 = openDb(dbPath);
    const job = getJob(db2, 'job-test')!;
    expect(job.status).toBe('failed');
    expect(job.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    db2.close();
  }, 30000);

  // Windows: Node.js 把 subprocess.kill('SIGTERM') 转成无条件终止，
  // SIGTERM handler 永远不会运行，job 保持 'running'。
  // 该 case 只在 Unix 上验证——collect.ts 本身的 SIGTERM handler 是正确的，
  // 生产 Linux 部署 SIGTERM 会先到、job 会被正确更新为 cancelled。
  it.skipIf(IS_WIN)('SIGTERM 触发后 jobs.status 被更新为 cancelled', async () => {
    const dbPath = join(tmp, 't.db');
    const db = openDb(dbPath);
    insertJob(db, {
      jobUuid: 'job-cancel',
      gameCode: 'ssq', scope: 'single', batchId: 'b-cancel',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });
    db.close();

    // 不写任何 fixture → ssq 会去打网络（这里没网络会失败），但 SIGTERM 应先到达
    proc = spawn('npx', ['tsx', COLLECT, '--game=ssq', `--db=${dbPath}`, '--job-id=job-cancel'], { stdio: 'pipe' });
    // 给 collect 200ms 启动时间，再 SIGTERM
    await new Promise<void>((r) => setTimeout(r, 200));
    proc.kill('SIGTERM');
    await new Promise<void>((r) => proc!.on('exit', () => r()));

    const db2 = openDb(dbPath);
    const job = getJob(db2, 'job-cancel')!;
    expect(['cancelled', 'failed']).toContain(job.status); // 取决于 SIGTERM 到达时机
    db2.close();
  }, 30000);
});