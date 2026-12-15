// 后台 LSTM 训练任务的启动器。
//
// 与采集任务（jobs/runner.ts）同一套模式：Server Action 只负责「启动」，
// 训练进程独立运行，日志落文件，页面轮询状态。绝不把训练放进请求内同步执行。

import { spawn, spawnSync, type ChildProcess, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  findRunningTrainJobForGame, finishTrainJob, insertTrainJob, updateTrainJobStatus, randomUUID,
  listActiveTrainJobs, stderrLogPath,
} from './db';
import { rawPath } from '../paths';
import { spawnNodeScript } from '../spawn-tool';

const TRAIN_TS = join(process.cwd(), 'scripts', 'train-lstm.ts');

export interface SpawnTrainOptions {
  gameCode: string;
  triggerUserId: number | null;
  epochs?: number;
  batchSize?: number;
  trigger?: string;
  /** 训练计划代码；写入 jobs.options，便于把一次训练和它的计划对应起来。 */
  planCode?: string;
  /** 训练分区：缺省主号区；'special' = 特别号区。 */
  zone?: 'main' | 'special';
}

export interface SpawnTrainResult {
  jobUuid: string;
  pid: number | null;
  logPath: string;
}

export class TrainRunningError extends Error {
  constructor(public readonly existingJobUuid: string) {
    super(`train job #${existingJobUuid} 正在跑`);
  }
}

/** 训练日志固定在采集存档根目录下（该目录已被 .gitignore 整体忽略）。 */
export function trainLogPath(jobUuid: string): string {
  return rawPath('train', '.log', `${jobUuid}.log`);
}

/**
 * 训练子进程 stderr 的旁路副本（诊断用）。
 *
 * 为什么需要：脚本自己写的日志靠 main() 里的 teeOutput，但**脚本还没跑起来**
 * 就崩掉的情况（tsx 没装、脚本路径不存在、模块解析失败、V8 内存耗尽）
 * 一行日志都不会有 —— stdio 是 'ignore'，stderr 被直接丢掉，任务行最后只剩
 * 看门狗的「进程已退出」。把 stderr 复制到旁边一个文件，事后至少能看到
 * 「Cannot find module …」这种原始报错。
 *
 * 路径由 db.ts 的 `stderrLogPath` 统一派生 —— 训练日志页与 summarizeTrainLog
 * 也按同一规则去找这份副本。
 */
export function trainStderrPath(jobUuid: string): string {
  return stderrLogPath(trainLogPath(jobUuid));
}

/**
 * 拼后台训练任务的命令行参数。
 *
 * ⚠ **只放脚本自己的参数**（`--game=…` 那些），**不要**再放 'tsx' 与脚本路径 ——
 * spawnNodeScript 已经负责把它们放到正确位置（`node <tsx cli> <脚本> <参数…>`）。
 *
 * 早先这里多传了 'tsx' 与脚本路径 → 子进程收到
 * `… train-lstm.ts tsx train-lstm.ts --game=ssq …` → 训练脚本的参数解析是
 * **严格**的（多余的位置参数直接报错）→ main() 在装 tee 之前就抛异常退出 →
 *   · 日志文件是 runner 建的（0 字节）→ 「训练日志为空」，看不出任何原因；
 *   · 错误走 stderr，而 stdio 是 'ignore' → 错误被丢掉，哪都看不到；
 *   · 任务行没被更新 → 最后由看门狗写成「pid dead」，完全指错方向。
 *
 * （采集脚本的参数解析不严格，多余的位置参数被忽略 → 同样的写法在采集那边
 * 一直没暴露，直到训练也用上严格解析才炸出来。）
 */
export function buildTrainArgs(
  opts: { gameCode: string; epochs?: number; batchSize?: number; zone?: 'main' | 'special' },
  jobUuid: string,
  logPath: string,
): string[] {
  const args = [
    `--game=${opts.gameCode}`,
    `--job-id=${jobUuid}`,
    `--log-file=${logPath}`,
  ];
  if (opts.epochs !== undefined) args.push(`--epochs=${opts.epochs}`);
  if (opts.batchSize !== undefined) args.push(`--batch-size=${opts.batchSize}`);
  if (opts.zone === 'special') args.push('--zone=special');
  return args;
}

export async function spawnTrain(opts: SpawnTrainOptions): Promise<SpawnTrainResult> {
  // 串行闸门：同一台服务器上同一时刻只允许一个训练任务在跑。
  //
  // 为什么不是「每个彩种各跑一个」：8 个 LSTM 同时 fit 会把 4 核 CPU 与内存
  // 打满（每个 LSTM 都要吃一份特征张量），训练页本来也不支持并发；
  // 需求明确是「一个训完再训下一个」。
  //
  // 这个闸门放在 spawnTrain（唯一的启动入口）而不是各个调用点，
  // 是为了让后台按钮、调度器、命令行三条路径都受同一把锁约束。
  const active = await listActiveTrainJobs();
  if (active.length > 0) {
    // 抛出的 uuid 指向「当前正在跑的那个」—— 串行语义下它才是该让路的那个。
    throw new TrainRunningError(active[0]!.jobUuid);
  }

  const existing = await findRunningTrainJobForGame(opts.gameCode);
  if (existing) throw new TrainRunningError(existing.jobUuid);

  const jobUuid = randomUUID();
  const logPath = trainLogPath(jobUuid);

  await insertTrainJob({
    jobUuid,
    gameCode: opts.gameCode,
    scope: 'single',
    status: 'pending',
    triggerUserId: opts.triggerUserId,
    pid: null,
    logPath,
    options: {
      epochs: opts.epochs,
      batchSize: opts.batchSize,
      trigger: opts.trigger ?? 'manual',
      ...(opts.planCode ? { planCode: opts.planCode } : {}),
      ...(opts.zone === 'special' ? { zone: opts.zone } : {}),
    },
  });

  // 上面的 listActiveTrainJobs 只能挡住「已有任务」的常规场景；两次点击几乎同时到达时
  // 两者都可能通过检查并插入。插入后再确认自己是全局最早的活动训练任务：
  // 依赖 id 自增 + 自动提交，后插入的一方必然看到先插入的记录，从而让出。
  const activeAfter = await listActiveTrainJobs();
  const owner = activeAfter[0];
  if (!owner || owner.jobUuid !== jobUuid) {
    await finishTrainJob(jobUuid, 'failed', '与并发训练任务冲突，已让出', 1);
    throw new TrainRunningError(owner?.jobUuid ?? jobUuid);
  }

  let logFd: number | null = null;
  let errFd: number | null = null;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    // stdout/stderr 直接写文件：不经过父进程管道，避免长时间训练把管道缓冲写满。
    logFd = openSync(logPath, 'a');

    const args = buildTrainArgs(opts, jobUuid, logPath);

    // stderr 再复制一份到旁路文件：脚本在装 tee 之前就崩掉时，主日志是 0 字节，
    // 只有这里能留下 tsx / Node 的原始报错（见 trainStderrPath 的说明）。
    errFd = openSync(trainStderrPath(jobUuid), 'w');

    const spawnOpts: NodeSpawnOptions = {
      detached: true,
      // stdout/stderr 不再重定向到日志文件。
      //
      // 原因（实测）：Windows 上经 shell 启动的子进程不会继承这个文件句柄——
      // 同样的 spawn 配置下，npx.cmd --version 的输出没有落到日志文件里，
      // 后台训练任务因此产生 0 字节日志，训练页看不到任何进度。
      //
      // 改为由训练脚本自己 tee 写入 --log-file（train-lstm.ts 的 teeOutput），
      // 单一写入方，避免在能正常继承句柄的平台上产生重复日志。
      //
      // stderr 例外：它复制到旁路文件（只用于诊断，不参与页面展示），
      // 因为「脚本还没起来就崩」这一类错误永远到不了 tee。
      stdio: ['ignore', 'ignore', errFd],
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
    };
    // 直接 spawn node + tsx CLI，不经 npx/shell：
    // Windows 上 npx 是 .cmd 包装脚本，必须经 shell 启动，而 detached+shell
    // 会弹出控制台窗口（windowsHide 管不住 shell 派生的窗口）——
    // 开发机上跑调度任务时，屏幕上会一个接一个弹出训练黑窗口。
    const child: ChildProcess = spawnNodeScript(TRAIN_TS, args, spawnOpts);

    await updateTrainJobStatus(jobUuid, { status: 'running', pid: child.pid ?? null });
    child.unref();

    return { jobUuid, pid: child.pid ?? null, logPath };
  } catch (error) {
    await updateTrainJobStatus(jobUuid, {
      status: 'failed',
      error: `spawn failed: ${(error as Error).message ?? String(error)}`,
      exitCode: 1,
    });
    throw error;
  } finally {
    if (logFd !== null) {
      try {
        closeSync(logFd);
      } catch (error) {
        console.error('[train-runner] 关闭日志文件描述符失败：', error);
      }
    }
    if (errFd !== null) {
      try {
        closeSync(errFd);
      } catch (error) {
        console.error('[train-runner] 关闭 stderr 文件描述符失败：', error);
      }
    }
  }
}

/**
 * 取消训练进程。
 *
 * Windows 下进程树是 cmd.exe → node/tsx，只 kill 顶层 pid 会留下真正的训练进程，
 * 因此用 taskkill /T /F 整棵树一起结束；POSIX 下 SIGTERM 足够。
 */
export function cancelTrainByPid(pid: number): boolean {
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
    });
    // 128 = 进程不存在（已经被 watchdog 或自己退出），视为取消成功。
    return result.status === 0 || result.status === 128;
  }
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    return false;
  }
}
