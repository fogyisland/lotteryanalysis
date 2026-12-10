// src/lib/paths.ts
//
// 运行时目录的**唯一**解析入口。
//
// 采集存档与任务日志的根目录由 LOTTERY_RAW_ROOT 决定：服务器上指向
// /var/lib/lottery/raw（独立于应用目录，重新部署不丢数据）。
//
// 为什么要统一：早先只有 app/lib/archive.ts（后台「采集存档」列表）认这个
// 环境变量，而**写入端**（src/lib/archive.ts、collect/args.ts、jobs/runner.ts、
// train/runner.ts）与其它读取端（jobs/log-files.ts、jobs/log-stream.ts）全都写死
// 相对路径 'data/raw'。服务器上的后果是：
//   · 存档和日志被写进应用目录 /opt/lottery/data/raw —— 重新部署就没了；
//   · 后台「采集存档」列表读的是 /var/lib/lottery/raw —— 永远是空的；
//   · 两边目录不一致，日志流的安全校验也会把合法的路径判成越界。
//
// 这里把三件事收敛到一处：根目录的原始值（保持相对/绝对语义）、绝对路径、
// 以及「允许访问的根目录集合」（老库里 jobs.log_path 存的是相对路径，要继续能读）。

import { join, resolve } from 'node:path';

/** 根目录的原始值：环境变量给的（绝对）路径，或相对 cwd 的 data/raw。 */
export function rawRootSpec(): string {
  return process.env.LOTTERY_RAW_ROOT ?? 'data/raw';
}

/** 根目录的绝对路径（用于比较、读写、目录列举）。 */
export function rawRoot(): string {
  // turbopackIgnore：根目录来自环境变量，静态分析无法确定它指向哪里，
  // 会把整个项目 trace 进构建产物。data/ 已在 next.config.ts 的
  // outputFileTracingExcludes 里排除，这里再关掉 tracing 本身。
  return resolve(/*turbopackIgnore: true*/ process.cwd(), rawRootSpec());
}

/** 根目录下的相对/绝对路径（跟随 rawRootSpec 的语义）。 */
export function rawPath(...segments: string[]): string {
  return join(/*turbopackIgnore: true*/ rawRootSpec(), ...segments);
}

/**
 * 允许访问的根目录集合。
 *
 * 除了环境变量指向的根，还保留历史遗留的 `<cwd>/data/raw` —— 老库
 * jobs.log_path 里存的是相对路径（'data/raw/ssq/.log/x.log'），换台机器、
 * 改了环境变量之后仍然要能读到这些历史日志。
 */
export function allowedRawRoots(): string[] {
  const roots = [rawRoot()];
  const legacy = resolve(process.cwd(), 'data', 'raw');
  if (!roots.includes(legacy)) roots.push(legacy);
  return roots;
}
