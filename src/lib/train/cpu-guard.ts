// src/lib/train/cpu-guard.ts
//
// CPU 配额守卫：把训练进程的整体占用压在上限之下，默认给系统留 10%。
//
// 为什么需要：训练是**唯一**能吃满 CPU 的进程（纯 JS 后端下 LSTM 单线程就能占满
// 一整个核），30 轮约 45 分钟、100 轮约 2–3 小时。服务器上它和 Web 服务跑在同一
// 台机器，训练一跑起来，页面响应、采集、备份都要排队 —— 表现为「系统过载」。
//
// 怎么限：按**占空比**限，而不是按核数限。
//   占用率 = 累计 CPU 时间 / 累计墙钟时间
// 单线程进程最多 100%（占满一个核），限到 90% 就等于「每跑 9 分钟让出 1 分钟」。
// 实现方式是在每轮训练结束后检查累计占用率，超了就**同步补睡**：
//   需要补睡 = 累计CPU时间 / 上限 - 累计墙钟时间
// 补睡期间不消耗 CPU（Atomics.wait 是真睡，不是忙等），墙钟继续走、CPU 时间不变，
// 下一次检查时占用率就回到上限以内。
//
// 为什么用同步睡而不是 setTimeout：训练循环（tfjs 的 fit）在回调里跑，
// 异步等待会让事件循环继续转、也可能被别的事件打断；同步睡语义最直白 ——
// 「这段时间这个进程什么都不做」。
//
// ⚠ 上限的含义是「允许占用**整机** CPU 的比例」，不是「单核占空比」：
// 原生后端是多线程的（TensorFlow 线程池），进程 CPU 时间可以超过墙钟时间。
// 上限 = 比例 × 核数，于是：
//   · 16 核机器 → 上限 14.4 核（原生后端可以跑满线程池，机器仍留 10%）；
//   · 1 核机器  → 上限 0.9 核（单线程训练让出 10%）。
// 单线程的纯 JS 后端在多核机器上占空比只有 1，永远不会触发补睡 —— 这是对的，
// 它本来就只占一个核；机器级的硬上限另有 systemd 的 CPUQuota 兜底。
//
// 上限可用环境变量 LOTTERY_CPU_MAX_RATIO 调整（0..1，默认 0.9；设 1 表示不限）。

import { availableParallelism, cpus } from 'node:os';

/** 默认占用率上限：给系统留 10%。 */
export const DEFAULT_MAX_CPU_RATIO = 0.9;

/** 单次补睡上限（毫秒）：避免一次性睡太久，误差分摊到后续几轮。 */
export const DEFAULT_MAX_SLEEP_MS = 5_000;

/** 机器可用核数（拿不到就退到 os.cpus().length，再不行按 1 算）。 */
export function availableCores(): number {
  try {
    const count = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
    return Number.isFinite(count) && count > 0 ? count : 1;
  } catch {
    return 1;
  }
}

/** 从环境变量读占用率上限；非法值回退默认。 */
export function maxCpuRatioFromEnv(raw: string | undefined = process.env.LOTTERY_CPU_MAX_RATIO): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_CPU_RATIO;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) return DEFAULT_MAX_CPU_RATIO;
  return parsed;
}

export interface CpuGuardOptions {
  /** 允许占用的整机 CPU 比例（0..1）。默认 0.9。 */
  maxRatio?: number;
  /** 机器核数；默认取系统可用核数。 */
  cores?: number;
  /** 单次补睡上限（毫秒）。默认 5000。 */
  maxSleepMs?: number;
  /** 墙钟（毫秒）。默认 Date.now。 */
  now?: () => number;
  /** 进程累计 CPU 时间（微秒，user+system）。默认 process.cpuUsage()。 */
  cpuUsage?: () => { user: number; system: number };
  /** 补睡实现（毫秒）。默认同步睡，不占 CPU。 */
  sleep?: (ms: number) => void;
}

/** 同步睡指定毫秒：真睡，不烧 CPU。 */
export function sleepSync(ms: number): void {
  if (ms <= 0) return;
  // SharedArrayBuffer + Atomics.wait 是 Node 里唯一「不占 CPU 的阻塞等待」。
  // 浏览器主线程不允许，但这里是服务端脚本。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 占空比守卫。调用 pace() 检查一次，必要时补睡。
 *
 * 上限 = 允许占用的整机 CPU 比例 × 机器核数（见文件头注释）。
 */
export class CpuGuard {
  /** 允许占用的整机 CPU 比例（0..1）。 */
  private readonly maxRatio: number;
  /** 机器核数。 */
  private readonly cores: number;
  /** 实际允许的 CPU 占用（核）。 */
  private readonly limitCores: number;
  private readonly maxSleepMs: number;
  private readonly now: () => number;
  private readonly cpuUsage: () => { user: number; system: number };
  private readonly sleep: (ms: number) => void;
  private readonly startWallMs: number;
  private readonly startCpuUs: number;

  constructor(options: CpuGuardOptions = {}) {
    this.maxRatio = options.maxRatio ?? DEFAULT_MAX_CPU_RATIO;
    this.cores = options.cores ?? availableCores();
    this.limitCores = this.maxRatio * this.cores;
    this.maxSleepMs = options.maxSleepMs ?? DEFAULT_MAX_SLEEP_MS;
    this.now = options.now ?? (() => Date.now());
    this.cpuUsage = options.cpuUsage ?? (() => process.cpuUsage());
    this.sleep = options.sleep ?? sleepSync;
    this.startWallMs = this.now();
    const baseline = this.cpuUsage();
    this.startCpuUs = baseline.user + baseline.system;
  }

  /** 当前累计占用率（单位：核；单线程进程 ≤1，多线程可 >1）。 */
  ratio(): number {
    const wallMs = this.now() - this.startWallMs;
    if (wallMs <= 0) return 0;
    const current = this.cpuUsage();
    const cpuMs = (current.user + current.system - this.startCpuUs) / 1000;
    return cpuMs / wallMs;
  }

  /**
   * 检查一次占用率，超上限就补睡。
   *
   * 返回本次补睡的毫秒数（0 表示没睡）。
   */
  pace(): number {
    if (this.maxRatio >= 1) return 0;

    const wallMs = this.now() - this.startWallMs;
    if (wallMs <= 0) return 0;

    const current = this.cpuUsage();
    const cpuMs = (current.user + current.system - this.startCpuUs) / 1000;
    const usedCores = cpuMs / wallMs;
    if (usedCores <= this.limitCores) return 0;

    // 要让 cpuMs / (wallMs + sleep) <= limitCores ⇒ sleep >= cpuMs/limitCores - wallMs
    const neededMs = cpuMs / this.limitCores - wallMs;
    const sleepMs = Math.min(Math.ceil(neededMs), this.maxSleepMs);
    if (sleepMs <= 0) return 0;
    this.sleep(sleepMs);
    return sleepMs;
  }

  /** 允许的整机 CPU 比例（0..1）。 */
  get ratioLimit(): number {
    return this.maxRatio;
  }

  /** 允许占用的 CPU 核数（便于写进日志）。 */
  get limit(): number {
    return this.limitCores;
  }

  /** 机器核数。 */
  get coreCount(): number {
    return this.cores;
  }
}
