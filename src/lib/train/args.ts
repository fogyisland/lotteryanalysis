// 训练脚本的参数解析（独立成模块以便单元测试）。
//
// 支持：
//   npx tsx scripts/train-lstm.ts ssq
//   npx tsx scripts/train-lstm.ts --game=ssq
//   npx tsx scripts/train-lstm.ts --all
//   npx tsx scripts/train-lstm.ts --game=ssq --epochs=50 --batch-size=32
//   npx tsx scripts/train-lstm.ts --game=ssq --job-id=<uuid> --log-file=<path>
//   npx tsx scripts/train-lstm.ts --game=ssq --zone=special   （训练特别号区模型）
//   npx tsx scripts/train-lstm.ts --game=ssq --allow-slow-backend   （本机冒烟用，见下）
//
// 注意：--job-id 由后台任务 runner 传入，用于把训练进度写回 model_train_jobs；
// --log-file 是**后台任务也要传**的 —— runner 不再用文件描述符重定向
// （stdio 是 'ignore'，Windows 上经 shell 启动的子进程也继承不到那个句柄），
// 而是由脚本自己 tee 写日志（见 scripts/train-lstm.ts 的 teeOutput）。
//
// --allow-slow-backend：默认**不允许**在没有 tfjs-node 原生 binding 的环境里
// 训练（Windows 上装不上原生 binding，训练退回纯 JS，慢一个数量级以上）。
// 训练应该在服务器上跑；确实要在本机冒烟验证时才显式加这个开关。

import type { GameCode } from '../../../app/lib/games';

export const DEFAULT_EPOCHS = 100;
export const DEFAULT_BATCH_SIZE = 32;
export const MIN_EPOCHS = 1;
export const MAX_EPOCHS = 500;
export const MIN_BATCH_SIZE = 1;
export const MAX_BATCH_SIZE = 512;

/**
 * 训练分区。
 *
 * 定义在 args.ts（而不是 model-paths）是因为本文件会被后台页面**客户端**
 * 打包，而 model-paths 依赖 node:fs。结构与 `ModelZone` 完全一致。
 */
export type TrainZone = 'main' | 'special';

export interface TrainArgs {
  /** 单彩种训练；与 all 互斥，缺失时由调用方报错。 */
  gameCode: GameCode | null;
  all: boolean;
  epochs: number | null;
  batchSize: number | null;
  jobId: string | null;
  logFile: string | null;
  /** 训练分区：主号区（缺省）或特别号区。 */
  zone: TrainZone;
  /**
   * 允许在没有原生后端（纯 JS）的环境里训练。
   *
   * 默认 false：没有 tfjs-node 原生 binding 时训练慢一个数量级以上
   * （100 epochs 要几小时），训练应该放在有原生后端的服务器上跑。
   */
  allowSlowBackend: boolean;
}

export class TrainArgsError extends Error {}

function readIntArg(flag: string, raw: string, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new TrainArgsError(`${flag} 需要 ${min}–${max} 之间的整数，收到：${raw}`);
  }
  return value;
}

export function parseTrainArgs(argv: string[]): TrainArgs {
  const parsed: TrainArgs = {
    gameCode: null,
    all: false,
    epochs: null,
    batchSize: null,
    jobId: null,
    logFile: null,
    allowSlowBackend: false,
    zone: 'main',
  };

  for (const arg of argv) {
    if (arg === '--all') {
      parsed.all = true;
      continue;
    }
    if (arg === '--allow-slow-backend') {
      parsed.allowSlowBackend = true;
      continue;
    }
    if (arg.startsWith('--game=')) {
      parsed.gameCode = arg.slice('--game='.length) as GameCode;
      continue;
    }
    if (arg.startsWith('--epochs=')) {
      parsed.epochs = readIntArg('--epochs', arg.slice('--epochs='.length), MIN_EPOCHS, MAX_EPOCHS);
      continue;
    }
    if (arg.startsWith('--batch-size=')) {
      parsed.batchSize = readIntArg(
        '--batch-size',
        arg.slice('--batch-size='.length),
        MIN_BATCH_SIZE,
        MAX_BATCH_SIZE,
      );
      continue;
    }
    if (arg.startsWith('--zone=')) {
      const value = arg.slice('--zone='.length).trim();
      if (value !== 'main' && value !== 'special') {
        throw new TrainArgsError(`--zone 只支持 main / special，收到：${value}`);
      }
      parsed.zone = value;
      continue;
    }
    if (arg.startsWith('--job-id=')) {
      const value = arg.slice('--job-id='.length).trim();
      parsed.jobId = value.length > 0 ? value : null;
      continue;
    }
    if (arg.startsWith('--log-file=')) {
      const value = arg.slice('--log-file='.length).trim();
      parsed.logFile = value.length > 0 ? value : null;
      continue;
    }
    if (arg.startsWith('--')) {
      throw new TrainArgsError(`未知参数：${arg}`);
    }
    // 位置参数：第一个视为彩种；多余的参数直接报错，避免静默忽略。
    if (parsed.gameCode === null) {
      parsed.gameCode = arg as GameCode;
      continue;
    }
    throw new TrainArgsError(`多余的参数：${arg}`);
  }

  if (parsed.all && parsed.gameCode !== null) {
    throw new TrainArgsError('--all 与单彩种参数不能同时使用');
  }

  return parsed;
}
