import { randomUUID } from 'node:crypto';
import { rawPath } from '../paths';

export interface CollectArgs {
  replay: boolean;
  games: string[] | null;
  batchId: string;
  logFile: string;
  jobId: string | null;
  /** 采集计划代码；非空表示本次采集由某个计划触发，结果要写审计日志。 */
  planCode: string | null;
  /** 非 replay 模式下每个彩种最多抓取的期数；null 表示全量历史 */
  maxDraws: number | null;
}

export const DEFAULT_RECENT_DRAWS = 3;

/**
 * 解析 collect.ts 的命令行参数。
 *
 * 单独抽成纯函数（不碰数据库、不在导入时启动采集），便于单测覆盖
 * `--recent` / `--full` / `--replay` 的范围语义——这三者的组合直接决定
 * 一次任务会抓多少数据，出错代价很高。
 */
export function parseCollectArgs(argv: string[]): CollectArgs {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const batchId = argv.find((a) => a.startsWith('--batch-id='))?.slice('--batch-id='.length);
  const logFile = argv.find((a) => a.startsWith('--log-file='))?.slice('--log-file='.length);
  const jobId = argv.find((a) => a.startsWith('--job-id='))?.slice('--job-id='.length);
  const planCode = argv.find((a) => a.startsWith('--plan='))?.slice('--plan='.length);
  const recentArg = argv.find((a) => a.startsWith('--recent='))?.slice('--recent='.length);
  const recent = recentArg === undefined ? DEFAULT_RECENT_DRAWS : Number(recentArg);
  const replay = argv.includes('--replay');
  return {
    replay,
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    batchId: batchId ?? randomUUID(),
    logFile: logFile ?? rawPath('.log', `${randomUUID()}.log`),
    jobId: jobId ?? null,
    planCode: planCode || null,
    // --full 与 --replay 都表示「不受最近 N 期限制」：回放从存档完整重建，
    // --full 从数据源逐页抓全部历史。
    maxDraws: replay || argv.includes('--full')
      ? null
      : Number.isFinite(recent) && recent >= 1
        ? Math.floor(recent)
        : DEFAULT_RECENT_DRAWS,
  };
}
