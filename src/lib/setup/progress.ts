// src/lib/setup/progress.ts
//
// 初始化向导的**进度**：服务端写进度、客户端轮询显示。
//
// ## 为什么需要
//
// 第 ① 页要建 16 张表（实测约 17 秒），第 ④ 页要导入 3.8 万期历史数据
// （实测约 16 秒）。这两段都是**同步的 server action** —— 浏览器拿不到任何
// 中间状态，页面只有一个转圈的按钮。
//
// 后果实测过：用户以为卡住了 → 重复点「开始初始化」→ 重复建表 / 重复导入
// （建表是幂等的所以没炸，但用户体验很差，而且不知道到底在干什么）。
//
// ## 为什么用文件而不是内存
//
// server action 与 /api 路由**不一定在同一个进程**（Next 的多 worker 部署）。
// 内存版（globalThis）在跨进程时会读不到 → 进度条永远停在 0%。
// 文件放在运行时数据目录（可写），跨进程也读得到。
//
// 读不到 / 写不进去时**不能影响初始化本身** —— 进度只是锦上添花，
// 客户端会退化成「只显示已用时 N 秒」。

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { rawRoot } from '../paths';

export type SetupProgressState = 'running' | 'done' | 'error';

export interface SetupProgress {
  id: string;
  /** 第几步（1–4）。 */
  step: number;
  /** 0–100。 */
  percent: number;
  /** 当前阶段的中文说明。 */
  stage: string;
  /** 更细的补充说明（例：已解析 38,543 期）。 */
  detail: string;
  state: SetupProgressState;
  /** 最后更新时间（毫秒）。 */
  updatedAt: number;
}

/** 超过这个时间的进度视为过期（客户端不再显示）。 */
const MAX_AGE_MS = 30 * 60 * 1000;

/** 进度文件最长保留时间（超时的文件会被顺手清掉）。 */
const FILE_TTL_MS = 60 * 60 * 1000;

/**
 * id 的合法性：只允许安全字符。
 *
 * 为什么严格校验：id 会拼进文件路径 —— 必须是白名单字符，
 * 否则就成了路径穿越（../../etc/passwd）。
 */
export function isValidProgressId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

function progressDir(): string {
  // 目录名不带 setup —— 这套进度通道现在是**通用**的
  // （初始化向导的第 ①④ 页、后台的备份导入共用）。
  return resolve(rawRoot(), 'progress');
}

function progressPath(id: string): string {
  return join(progressDir(), `${id}.json`);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 顺手清掉过期的进度文件（目录里最多几十个小文件，开销可忽略）。 */
function cleanupOldFiles(): void {
  try {
    const dir = progressDir();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > FILE_TTL_MS) unlinkSync(path);
      } catch {
        // 删不掉就下次再说
      }
    }
  } catch {
    // 目录还不存在或读不到 → 忽略
  }
}

/** 写入进度。写失败只记日志，绝不影响初始化本身。 */
export function writeProgress(progress: SetupProgress): void {
  try {
    const path = progressPath(progress.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(progress), 'utf8');
  } catch (error) {
    console.error('[setup-progress] 写入进度失败：', error);
  }
}

/** 读取进度；没有 / 过期 / 非法 id 一律返回 null。 */
export function readProgress(id: string): SetupProgress | null {
  if (!isValidProgressId(id)) return null;
  try {
    const parsed = JSON.parse(readFileSync(progressPath(id), 'utf8')) as SetupProgress;
    if (!parsed || typeof parsed.percent !== 'number') return null;
    if (Date.now() - (parsed.updatedAt ?? 0) > MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 删掉某个 id 的进度文件。 */
export function clearProgress(id: string): void {
  if (!isValidProgressId(id)) return;
  try {
    unlinkSync(progressPath(id));
  } catch {
    // 不存在就无所谓
  }
}

/** 服务端用的进度上报器。 */
export interface ProgressReporter {
  /** 报告一个中间状态。 */
  update: (percent: number, stage: string, detail?: string) => void;
  /** 报告成功结束。 */
  done: (stage?: string, detail?: string) => void;
  /** 报告失败。 */
  fail: (stage: string, detail?: string) => void;
}

/**
 * 创建一个进度上报器。
 *
 * @param id   客户端生成的 id（表单里的 progressId）
 * @param step 第几步
 */
export function createProgressReporter(id: string, step: number): ProgressReporter | null {
  if (!isValidProgressId(id)) return null;
  cleanupOldFiles();
  const write = (percent: number, stage: string, detail: string, state: SetupProgressState): void => {
    writeProgress({
      id,
      step,
      percent: clampPercent(percent),
      stage,
      detail,
      state,
      updatedAt: Date.now(),
    });
  };
  return {
    update: (percent, stage, detail = '') => write(percent, stage, detail, 'running'),
    done: (stage = '完成', detail = '') => write(100, stage, detail, 'done'),
    fail: (stage, detail = '') => write(100, stage, detail, 'error'),
  };
}
