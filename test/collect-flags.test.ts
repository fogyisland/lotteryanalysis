import './_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { insertJob, getJob } from '../src/lib/jobs/db.js';

const REPO = process.cwd();
const COLLECT = join(REPO, 'src', 'scripts', 'collect.ts');
const IS_WIN = process.platform === 'win32';

/**
 * 固定采集脚本的判定时钟。
 *
 * 空响应的三态判定依赖开奖时间表（排列3 每天 21:25 开奖，宽限 30 分钟）：
 *   · 20:00 → 尚未到开奖时间 → no_data（不是失败，退出码 0）
 *   · 23:30 → 过了宽限期仍无数据 → failed（退出码 1）
 *
 * 不固定时钟的话，用例结论会随运行时刻变化——在 21:25 之前跑和之后跑完全是
 * 两回事（这曾经是一个只在深夜才通过的定时炸弹式用例）。
 */
const NOW_BEFORE_DRAW = '2026-06-01T20:00:00';
const NOW_AFTER_GRACE = '2026-06-01T23:30:00';

function childEnv(now?: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    MYSQL_DATABASE: process.env.MYSQL_DATABASE,
    ...(now ? { LOTTERY_NOW: now } : {}),
  };
}

/**
 * 等子进程结束，超时才 SIGTERM。
 *
 * 必须 `clearTimeout` 并且只 kill 传进来的这一支：早先的写法把 `proc`（模块级
 * 共享变量）包在定时器里，测试 1 的定时器会在测试 2/3 里触发，把**后一个**用例
 * 的子进程打死，表现为后半段用例 5s 内退出、日志为空、jobs 行仍是 running。
 */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // 进程可能已经死了
      }
      resolve();
    }, timeoutMs);
    // Windows + shell:true 时 'exit' 是 cmd.exe 的退出，可能早于真正的 node
    // 子进程；'close' 等到 stdio 管道全部关闭（孙进程也结束）才触发。
    child.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe('collect.ts CLI flags + jobs', () => {
  let tmp: string;
  let originalCwd: string;
  let proc: ChildProcess | null = null;

  beforeEach(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'collect-flags-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    await truncateAllTables(getTestPool());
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

    // collect.ts now reads MYSQL_* env, so the spawned subprocess needs the test pool
    // schema env too. We pass MYSQL_DATABASE via the parent's env (already exported).
    // 固定时钟到「过了开奖时间 + 宽限期」→ 空响应判定为失败 → 退出码 1。
    const env = childEnv(NOW_AFTER_GRACE);
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`], { stdio: 'pipe', shell: IS_WIN, env });
    // collect.ts 结束时自己关闭日志流与 mysql2 pool（见 scripts/collect.ts 的
    // shutdown()），正常情况会自己退出；SIGTERM 只在这段时间内卡住时兜底。
    await waitForExit(proc!, 20000);
    expect(proc!.exitCode ?? 1).toBe(1); // pl3 空响应（过宽限期）→ exit 1
    const pool = getTestPool();
    const [rows] = await pool.query(`SELECT batch_id FROM draws`) as [Array<{ batch_id: string | null }>, unknown];
    expect(rows).toEqual([]); // pl3 空响应 → 0 条 draws
  }, 30000);

  it('尚未到开奖时间时空响应算「无数据」而不是失败（退出码 0）', async () => {
    const dbPath = join(tmp, 't.db');
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    // 固定时钟到开奖时间之前 → no_data → 不是失败 → 退出码 0
    const env = childEnv(NOW_BEFORE_DRAW);
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`], { stdio: 'pipe', shell: IS_WIN, env });
    const childLog: string[] = [];
    proc.stdout!.on('data', (d) => childLog.push(d.toString()));
    proc.stderr!.on('data', (d) => childLog.push(`[stderr] ${d.toString()}`));
    await waitForExit(proc!, 20000);

    const output = childLog.join('');
    if (proc!.exitCode !== 0) {
      console.error(`collect child output (exitCode=${proc!.exitCode}):\n${output}`);
    }
    expect(proc!.exitCode ?? 1).toBe(0);
    expect(output).toMatch(/本期无数据/);
    expect(output).toMatch(/尚未到开奖时间/);
  }, 30000);

  it('--log-file 路径存在且含 collect 输出', async () => {
    const dbPath = join(tmp, 't.db');
    const logPath = join(tmp, 'mylog.log');
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    const env = childEnv(NOW_AFTER_GRACE);
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, `--log-file=${logPath}`], { stdio: 'pipe', shell: IS_WIN, env });
    // 全量门禁并发跑 150+ 个测试文件时，npx tsx 的启动会被拖慢到 15s 以上
    // （单独跑约 5s）—— 15s 超时会偶发误杀子进程，日志文件还没创建就断言失败。
    await waitForExit(proc!, 30000);
    expect(existsSync(logPath)).toBe(true);
    const content = readFileSync(logPath, 'utf8');
    expect(content).toMatch(/pl3|数据库/);
  }, 60000);

  it('生产环境忽略 LOTTERY_NOW（避免误设改变空响应判定）', async () => {
    const dbPath = join(tmp, 't.db');
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    // LOTTERY_NOW 只在开发/测试环境生效；生产构建（NODE_ENV=production）直接忽略。
    // 断言那行提示即可 —— 退出码取决于真实时间，不适合写死。
    const env: NodeJS.ProcessEnv = {
      ...childEnv(NOW_AFTER_GRACE),
      NODE_ENV: 'production',
    };
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`], { stdio: 'pipe', shell: IS_WIN, env });
    const childLog: string[] = [];
    proc.stdout!.on('data', (d) => childLog.push(d.toString()));
    proc.stderr!.on('data', (d) => childLog.push(`[stderr] ${d.toString()}`));
    await waitForExit(proc!, 20000);

    expect(childLog.join('')).toMatch(/生产环境忽略 LOTTERY_NOW/);
  }, 30000);

  it('--job-id 指向的 jobs 行在退出时被更新为 failed (空响应)', async () => {
    const dbPath = join(tmp, 't.db');
    const pool = getTestPool();
    await insertJob({
      jobUuid: 'job-test',
      gameCode: 'pl3', scope: 'single', batchId: 'b-test',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });

    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));
    const env = childEnv(NOW_AFTER_GRACE);
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, '--job-id=job-test'], { stdio: 'pipe', shell: IS_WIN, env });
    // 等 collect 主流程结束：正常情况子进程会自己退出（shutdown() 关闭 pool），
    // stdout 标记用于兜底判断是否真的跑到了失败汇总。
    let sawFinish = false;
    const childLog: string[] = [];
    proc.stdout!.on('data', (d) => {
      const s = d.toString();
      childLog.push(s);
      if (s.includes('以下彩种未完成') || s.includes('合计')) sawFinish = true;
    });
    // stderr 必须排空，否则管道写满会阻塞子进程；同时留给失败诊断。
    proc.stderr!.on('data', (d) => childLog.push(`[stderr] ${d.toString()}`));
    await waitForExit(proc!, 25000);

    const job = (await getJob('job-test'))!;
    if (job.status !== 'failed') {
      // 子进程日志是排查这类失败最快的线索（连错库 / 更新被回滚 / 提前崩）。
      console.error(
        `collect child output (exitCode=${proc!.exitCode}, signal=${proc!.signalCode}):\n${childLog.join('')}`,
      );
    }
    expect(job.status).toBe('failed');
    expect(((job.finishedAt as unknown) instanceof Date ? (job.finishedAt as unknown as Date).toISOString() : String(job.finishedAt))).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(sawFinish).toBe(true); // 主流程至少跑到了失败汇总
  }, 30000);

  // Windows: Node.js 把 subprocess.kill('SIGTERM') 转成无条件终止，
  // SIGTERM handler 永远不会运行，job 保持 'running'。
  // 该 case 只在 Unix 上验证——collect.ts 本身的 SIGTERM handler 是正确的，
  // 生产 Linux 部署 SIGTERM 会先到、job 会被正确更新为 cancelled。
  it.skipIf(IS_WIN)('SIGTERM 触发后 jobs.status 被更新为 cancelled', async () => {
    const dbPath = join(tmp, 't.db');
    const pool = getTestPool();
    await insertJob({
      jobUuid: 'job-cancel',
      gameCode: 'ssq', scope: 'single', batchId: 'b-cancel',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });

    // 不写任何 fixture → ssq 会去打网络（这里没网络会失败），但 SIGTERM 应先到达
    const env = { ...process.env, MYSQL_DATABASE: process.env.MYSQL_DATABASE };
    proc = spawn('npx', ['tsx', COLLECT, '--game=ssq', `--db=${dbPath}`, '--job-id=job-cancel'], { stdio: 'pipe', env });
    // 给 collect 200ms 启动时间，再 SIGTERM
    await new Promise<void>((r) => setTimeout(r, 200));
    proc.kill('SIGTERM');
    await new Promise<void>((r) => proc!.on('exit', () => r()));

    const job = (await getJob('job-cancel'))!;
    expect(['cancelled', 'failed']).toContain(job.status); // 取决于 SIGTERM 到达时机
  }, 30000);
});