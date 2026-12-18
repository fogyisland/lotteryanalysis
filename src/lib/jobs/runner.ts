import { spawn, type ChildProcess, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import { join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pool } from '../db/client';
import { toMySQLDatetime } from '../db/util';
import { getCollectConfig } from '../settings';
import { findRunningJobForGame, insertJobIfNoneRunning, updateJobStatus, randomUUID } from './db';
import { rawPath } from '../paths';
import { spawnNodeScript } from '../spawn-tool';

export interface SpawnOptions {
  gameCode: string;
  scope: 'single' | 'all';
  triggerUserId: number | null;
  replay?: boolean;
  /** 全量历史：忽略后台设置的最近 N 期，向 collect.ts 传 --full */
  full?: boolean;
  /** 触发来源标记，写入 jobs.options。'manual' 表示手动/API 触发（区别于每日调度）。 */
  trigger?: string;
  /** 采集计划代码；非空时 collect.ts 会把本次结果写进审计日志。 */
  planCode?: string | null;
  /** 覆盖「每个彩种抓最近多少期」（采集计划自带范围时用）。 */
  recentDraws?: number;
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

/**
 * 拼后台采集任务的命令行参数。
 *
 * ⚠ **只放脚本自己的参数**（`--game=…` 那些），**不要**再放 'tsx' 与脚本路径 ——
 * spawnNodeScript 已经负责把它们放到正确位置（`node <tsx cli> <脚本> <参数…>`）。
 *
 * 早先这里多传了 'tsx' 与脚本路径 → 子进程收到多余的位置参数。采集脚本的
 * 参数解析**不严格**（多余的位置参数被忽略）→ 一直没出事；但训练脚本的解析
 * 是严格的 → 同样的写法在训练那边直接让脚本在装 tee 之前就退出
 * （日志 0 字节、错误被 stdio:'ignore' 丢掉、任务行最后只剩「pid dead」）。
 */
export function buildCollectArgs(
  opts: {
    gameCode: string;
    planCode?: string | null;
    full?: boolean;
    replay?: boolean;
    recentDraws: number;
  },
  batchId: string,
  logPath: string,
  jobUuid: string,
): string[] {
  const args = [
    `--game=${opts.gameCode}`,
    `--batch-id=${batchId}`,
    `--log-file=${logPath}`,
    `--job-id=${jobUuid}`,
  ];
  if (opts.planCode) args.push(`--plan=${opts.planCode}`);
  // --full 会让 collect.ts 的 maxDraws 变成 null（抓全量历史），与 --recent 互斥，
  // 同时传会让日志里的「抓取范围」说明前后矛盾，因此二选一。
  args.push(opts.full ? '--full' : `--recent=${opts.recentDraws}`);
  if (opts.replay) args.push('--replay');
  return args;
}

export async function spawnCollect(opts: SpawnOptions): Promise<SpawnResult> {
  const jobUuid = randomUUID();
  const batchId = randomUUID();
  const logPath = rawPath(opts.gameCode, '.log', `${batchId}.log`);

  // 「同彩种是否已在跑」的检查与插入必须**原子**（见 insertJobIfNoneRunning）：
  // 后台按钮、MCP 触发与调度 tick 并发时，两条独立语句会让同一彩种起两个进程。
  const created = await insertJobIfNoneRunning({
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
    options: {
      replay: opts.replay ?? false,
      full: opts.full ?? false,
      trigger: opts.trigger,
      ...(opts.planCode ? { planCode: opts.planCode } : {}),
    },
  });
  if (!created) {
    // 抢锁失败：读一下是谁在跑，好把它的 UUID 告诉调用方（后台据此提示「已在跑」）。
    // 读不到（对方恰好在这一瞬间结束）就只报「已在跑」，让用户再点一次。
    const existing = await findRunningJobForGame(opts.gameCode);
    throw new JobRunningError(existing?.jobUuid ?? 'unknown');
  }

  mkdirSync(dirname(logPath), { recursive: true });

  // 采集范围由后台设置决定（默认最近 3 期）；全量历史与 replay 不走这个上限。
  // 采集计划可以自带范围（plan.recentDraws），优先于全局设置。
  let recentDraws = 3;
  if (!opts.full) {
    if (typeof opts.recentDraws === 'number' && opts.recentDraws >= 1) {
      recentDraws = Math.floor(opts.recentDraws);
    } else {
      try {
        recentDraws = (await getCollectConfig(pool)).recentDraws;
      } catch (error) {
        console.error('[runner] 读取采集范围失败，回退到 3 期：', error);
      }
    }
  }

  const args = buildCollectArgs(
    {
      gameCode: opts.gameCode,
      planCode: opts.planCode,
      full: opts.full,
      replay: opts.replay,
      recentDraws,
    },
    batchId,
    logPath,
    jobUuid,
  );

  const spawnOpts: NodeSpawnOptions = {
    detached: true,
    // 输出不接管道：采集是以 detached 子进程跑的，父进程不读它的管道，
    // 管道缓冲写满（约 64 KB）子进程就会**永久阻塞** —— 全量回补 3.8 万期
    // 时必然触发。采集脚本自己把 stdout 与 stderr 都 tee 到 --log-file，
    // 这里 ignore 掉三个流即可。
    stdio: 'ignore',
    cwd: process.cwd(),
    env: process.env,
    windowsHide: true,
  };
  // 直接 spawn node + tsx CLI，不经 npx/shell：
  // Windows 上 npx 是 .cmd 包装脚本，不能直接 spawn（ENOENT/EINVAL），
  // 必须经由 shell 启动；而 detached+shell 会弹出控制台窗口
  //（windowsHide 只作用于直接 spawn 的进程，管不住 shell 派生的窗口）。
  let child: ChildProcess;
  try {
    child = spawnNodeScript(COLLECT_TS, args, spawnOpts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await updateJobStatus(jobUuid, {
      status: 'failed',
      // ⚠ 必须走 toMySQLDatetime（本地墙上时间）：started_at 是应用写的本地时间，
      // 这里若直接截 `toISOString()`（UTC），同一列的起止时间会差一个时区，
      // 后台「运行时长」就会算出负数（实测 -28794 秒）而只能显示「—」。
      finishedAt: toMySQLDatetime(new Date().toISOString()),
      error: `spawn failed: ${msg}`,
    }).catch((error: unknown) => {
      // 这条写库也失败的话，任务会永远停在 pending —— 必须留痕，否则后台看到的是
      // 一个「既没跑也没失败」的幽灵任务，日志里还什么都没有。
      console.error(`[runner] 标记任务 ${jobUuid} 为 failed 时写库也失败：`, error);
    });
    throw err;
  }

  await updateJobStatus(jobUuid, { status: 'running', pid: child.pid ?? null });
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