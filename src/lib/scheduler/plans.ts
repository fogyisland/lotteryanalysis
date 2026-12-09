// src/lib/scheduler/plans.ts
//
// 采集计划：可定义的抓取计划 + 计划执行的判定与触发。
//
// 为什么要有「计划」而不是只有一个全局 fireAt：
//   · 不同彩种的开奖时间不同（3D 每天 21:15、双色球周二四日 21:15、
//     大乐透周一三六 21:25、七星彩周二五日 21:30），「什么时候去抓今天这一期」
//     应该按计划表达，而不是全站一刀切。
//   · 计划要能回答「这次刷新到底抓到了什么」：没抓到 / 今天没数据 / 抓到了。
//     采集子进程在收尾时把三态结果写进审计日志（action='collect_plan_run'）。
//
// 计划只负责「何时触发、触发哪些彩种、抓多少」；抓取范围与结果判定在
// src/scripts/collect.ts 里，审计在 src/lib/audit.ts。

import type { Db } from '../db/client';
import { firstRow } from '../db/util';
import { spawnCollect, JobRunningError } from '../jobs/runner';
import { SOURCES } from '../sources/registry';

export type CollectPlanMode = 'recent' | 'full';

export interface CollectPlan {
  id: number;
  /** 计划标识，审计日志用它关联一次刷新。 */
  code: string;
  name: string;
  enabled: boolean;
  /** 触发时刻（本地时区 HH:mm）。 */
  fireAt: string;
  mode: CollectPlanMode;
  /** mode='recent' 时每个彩种抓最近多少期。 */
  recentDraws: number;
  /** 要抓的彩种；空数组 = 全部彩种。 */
  games: string[];
  /** 上次执行日期（YYYY-MM-DD），保证一天只跑一次。 */
  lastRunDate: string | null;
}

/** 播种用的默认计划代码。 */
export const DEFAULT_PLAN_CODE = 'daily';

interface CollectPlanRow {
  id: number;
  code: string;
  name: string;
  enabled: number;
  fire_at: string;
  mode: string;
  recent_draws: number;
  games: string;
  last_run_date: string | null;
}

function parseGames(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((g) => String(g).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function rowToPlan(row: CollectPlanRow): CollectPlan {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    enabled: row.enabled === 1,
    fireAt: row.fire_at,
    mode: row.mode === 'full' ? 'full' : 'recent',
    recentDraws: Number(row.recent_draws ?? 3),
    games: parseGames(row.games),
    lastRunDate: row.last_run_date,
  };
}

/** 解析 'HH:mm'；非法返回 null。 */
export function parseHhmm(value: string): { hh: number; mm: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return { hh, mm };
}

/** 本地时区下的 'YYYY-MM-DD'。 */
export function ymd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 计划今天的触发时刻；fireAt 非法返回 null。
 */
export function planFireAt(plan: CollectPlan, now: Date): Date | null {
  const parsed = parseHhmm(plan.fireAt);
  if (!parsed) return null;
  const at = new Date(now);
  at.setHours(parsed.hh, parsed.mm, 0, 0);
  return at;
}

/** 计划是否到点（已过今天的触发时刻，且今天还没跑过）。 */
export function isPlanDue(plan: CollectPlan, now: Date): boolean {
  if (!plan.enabled) return false;
  const at = planFireAt(plan, now);
  if (!at) return false;
  if (now < at) return false;
  return plan.lastRunDate !== ymd(now);
}

/** 列出全部计划（按触发时刻排序）。 */
export async function listCollectPlans(db: Db): Promise<CollectPlan[]> {
  const [rows] = await db.query(
    `SELECT id, code, name, enabled, fire_at, mode, recent_draws, games, last_run_date
       FROM collect_plans
      ORDER BY fire_at ASC, id ASC`,
    [],
  );
  return (rows as CollectPlanRow[]).map(rowToPlan);
}

export async function getCollectPlan(db: Db, code: string): Promise<CollectPlan | null> {
  const [rows] = await db.query(
    `SELECT id, code, name, enabled, fire_at, mode, recent_draws, games, last_run_date
       FROM collect_plans WHERE code = ? LIMIT 1`,
    [code],
  );
  const row = firstRow<CollectPlanRow>(rows);
  return row ? rowToPlan(row) : null;
}

/** 写入或更新一个计划。code 相同即视为更新。 */
export async function upsertCollectPlan(
  db: Db,
  input: {
    code: string;
    name: string;
    enabled: boolean;
    fireAt: string;
    mode: CollectPlanMode;
    recentDraws: number;
    games: string[];
  },
): Promise<void> {
  await db.query(
    `INSERT INTO collect_plans
       (code, name, enabled, fire_at, mode, recent_draws, games, last_run_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
     ON DUPLICATE KEY UPDATE
       name         = VALUES(name),
       enabled      = VALUES(enabled),
       fire_at      = VALUES(fire_at),
       mode         = VALUES(mode),
       recent_draws = VALUES(recent_draws),
       games        = VALUES(games),
       updated_at   = NOW()`,
    [
      input.code,
      input.name,
      input.enabled ? 1 : 0,
      input.fireAt,
      input.mode,
      input.recentDraws,
      JSON.stringify(input.games),
    ],
  );
}

/** 启用/停用一个计划；返回 false 表示计划不存在。 */
export async function setCollectPlanEnabled(db: Db, code: string, enabled: boolean): Promise<boolean> {
  const [result] = await db.query(
    `UPDATE collect_plans SET enabled = ?, updated_at = NOW() WHERE code = ?`,
    [enabled ? 1 : 0, code],
  );
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/** 记录计划今天已经执行过。 */
export async function markPlanRan(db: Db, code: string, date: string): Promise<void> {
  await db.query(
    `UPDATE collect_plans SET last_run_date = ?, updated_at = NOW() WHERE code = ?`,
    [date, code],
  );
}

/** 计划覆盖的彩种代码：空数组表示全部彩种。 */
export function planGames(plan: CollectPlan): string[] {
  if (plan.games.length === 0) {
    return [...new Set(SOURCES.map((s) => s.code))];
  }
  return plan.games;
}

export interface PlanRunOutcome {
  planCode: string;
  jobUuids: string[];
  skippedGames: string[];
}

/**
 * 执行一个计划：为计划里的每个彩种各起一个采集任务。
 *
 * 任务是 detached 子进程，这里不等它们结束——采集结果由子进程自己收尾时
 * 写进 jobs 表与审计日志（action='collect_plan_run'）。
 */
export async function runCollectPlan(
  db: Db,
  plan: CollectPlan,
  opts: { triggerUserId?: number | null } = {},
): Promise<PlanRunOutcome> {
  const jobUuids: string[] = [];
  const skippedGames: string[] = [];
  for (const gameCode of planGames(plan)) {
    try {
      const { jobUuid } = await spawnCollect({
        gameCode,
        scope: 'all',
        triggerUserId: opts.triggerUserId ?? null,
        replay: false,
        full: plan.mode === 'full',
        recentDraws: plan.recentDraws,
        planCode: plan.code,
      });
      jobUuids.push(jobUuid);
    } catch (error) {
      if (error instanceof JobRunningError) {
        skippedGames.push(gameCode);
        continue;
      }
      throw error;
    }
  }
  return { planCode: plan.code, jobUuids, skippedGames };
}

/** 找出当前到点、且今天还没执行过的计划。 */
export async function dueCollectPlans(db: Db, now: Date): Promise<CollectPlan[]> {
  const plans = await listCollectPlans(db);
  return plans.filter((plan) => plan.enabled && isPlanDue(plan, now));
}
