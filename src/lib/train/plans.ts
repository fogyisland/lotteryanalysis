// src/lib/train/plans.ts
//
// 训练计划（预设）：把「轮数 / 批大小 / 范围」固化成可命名、可复用的配置。
//
// 为什么需要：
//   · 训练时间几乎完全由 epochs 决定。纯 JS 后端下 100 轮要 2–3 小时，
//     10 轮只要十几分钟——「先快速验证一轮能不能收敛」和「正式重训」需要
//     两套参数，不该每次手填。
//   · batch_size 之前只有 CLI 能传，后台页面根本没有这个入口。
//
// 计划既可以在后台页面选着启动（startTrainByPlan），也可以被调度器按计划执行
// （runTrainPlan）。计划本身不带时间表——训练不适合按天跑，触发时机由人决定。

import type { Db } from '../db/client';
import { firstRow } from '../db/util';
import { spawnTrain, TrainRunningError } from './runner';
import { listActiveTrainJobs, listTrainPlanGamesRunToday } from './db';
import { MAX_EPOCHS, MIN_EPOCHS, MAX_BATCH_SIZE, MIN_BATCH_SIZE, DEFAULT_BATCH_SIZE } from './args';
import { parseHhmm, ymd } from '../scheduler/plans';
import { GAME_META } from '../predict/game-meta';

/** 全部可训练彩种（目录里的 8 个）。 */
function allGameCodes(): string[] {
  return Object.keys(GAME_META);
}

export type TrainPlanScope = 'single' | 'all';

export interface TrainPlan {
  id: number;
  /** 计划标识（审计日志用它关联一次训练）。 */
  code: string;
  name: string;
  enabled: boolean;
  epochs: number;
  batchSize: number;
  /** 'single' 每次训练一个彩种；'all' 一次训练全部彩种。 */
  scope: TrainPlanScope;
  /** 限定彩种；空数组 = 不限定。 */
  games: string[];
  /** 触发时刻 HH:mm；空字符串 = 不自动触发（只能手动跑）。 */
  fireAt: string;
  /** 每周哪几天触发（0=周日 … 6=周六）；null = 不限定（配合 fireAt 就是每天）。 */
  fireDays: number[] | null;
  lastRunDate: string | null;
}

interface TrainPlanRow {
  id: number;
  code: string;
  name: string;
  enabled: number;
  epochs: number;
  batch_size: number;
  scope: string;
  games: string;
  fire_at: string;
  fire_days: string | null;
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

/** 解析每周哪几天；null 表示不限定。 */
function parseDays(raw: string | null): number[] | null {
  if (raw === null || raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const days = parsed.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    return days.length > 0 ? days : null;
  } catch {
    return null;
  }
}

function rowToPlan(row: TrainPlanRow): TrainPlan {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    enabled: row.enabled === 1,
    epochs: Number(row.epochs),
    batchSize: Number(row.batch_size),
    scope: row.scope === 'all' ? 'all' : 'single',
    games: parseGames(row.games),
    fireAt: row.fire_at ?? '',
    fireDays: parseDays(row.fire_days ?? null),
    lastRunDate: row.last_run_date,
  };
}

/** 列出全部训练计划（按轮数升序，快的排前面）。 */
export async function listTrainPlans(db: Db): Promise<TrainPlan[]> {
  const [rows] = await db.query(
    `SELECT id, code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days, last_run_date
       FROM train_plans
      ORDER BY epochs ASC, id ASC`,
    [],
  );
  return (rows as TrainPlanRow[]).map(rowToPlan);
}

export async function getTrainPlan(db: Db, code: string): Promise<TrainPlan | null> {
  const [rows] = await db.query(
    `SELECT id, code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days, last_run_date
       FROM train_plans WHERE code = ? LIMIT 1`,
    [code],
  );
  const row = firstRow<TrainPlanRow>(rows);
  return row ? rowToPlan(row) : null;
}

/** 写入或更新一个训练计划（code 相同即视为更新）。 */
export async function upsertTrainPlan(
  db: Db,
  input: {
    code: string;
    name: string;
    enabled: boolean;
    epochs: number;
    batchSize: number;
    scope: TrainPlanScope;
    games: string[];
    /** 触发时刻 HH:mm；空 = 不自动触发。 */
    fireAt?: string;
    /** 每周哪几天；null = 不限定。 */
    fireDays?: number[] | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO train_plans
       (code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       name       = VALUES(name),
       enabled    = VALUES(enabled),
       epochs     = VALUES(epochs),
       batch_size = VALUES(batch_size),
       scope      = VALUES(scope),
       games      = VALUES(games),
       fire_at    = VALUES(fire_at),
       fire_days  = VALUES(fire_days),
       updated_at = NOW()`,
    [
      input.code,
      input.name,
      input.enabled ? 1 : 0,
      input.epochs,
      input.batchSize,
      input.scope,
      JSON.stringify(input.games),
      input.fireAt ?? '',
      input.fireDays ? JSON.stringify(input.fireDays) : null,
    ],
  );
}

export async function setTrainPlanEnabled(db: Db, code: string, enabled: boolean): Promise<boolean> {
  const [result] = await db.query(
    `UPDATE train_plans SET enabled = ?, updated_at = NOW() WHERE code = ?`,
    [enabled ? 1 : 0, code],
  );
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/** 记录计划今天已经跑过（同一计划一天只自动跑一次）。 */
export async function markTrainPlanRan(db: Db, code: string, date: string): Promise<void> {
  await db.query(
    `UPDATE train_plans SET last_run_date = ?, updated_at = NOW() WHERE code = ?`,
    [date, code],
  );
}

/**
 * 训练计划今天是否该跑。
 *
 * 训练按**周**排：fire_days 给出每周哪几天（0=周日），fire_at 给触发时刻。
 * fire_at 为空 = 不自动触发（只能手动跑）。
 */
export function isTrainPlanDue(plan: TrainPlan, now: Date): boolean {
  if (!plan.enabled) return false;
  if (!plan.fireAt) return false;
  if (plan.fireDays !== null && !plan.fireDays.includes(now.getDay())) return false;
  const parsed = parseHhmm(plan.fireAt);
  if (!parsed) return false;
  const at = new Date(now);
  at.setHours(parsed.hh, parsed.mm, 0, 0);
  if (now < at) return false;
  return plan.lastRunDate !== ymd(now);
}

/** 找出当前该跑的训练计划。 */
export async function dueTrainPlans(db: Db, now: Date): Promise<TrainPlan[]> {
  const plans = await listTrainPlans(db);
  return plans.filter((plan) => isTrainPlanDue(plan, now));
}

/** 参数是否合法（轮数 / 批大小）。 */
export function isValidTrainParams(epochs: number, batchSize: number): boolean {
  return (
    Number.isInteger(epochs) && epochs >= MIN_EPOCHS && epochs <= MAX_EPOCHS &&
    Number.isInteger(batchSize) && batchSize >= MIN_BATCH_SIZE && batchSize <= MAX_BATCH_SIZE
  );
}

/**
 * 进程内记录的「今天试过、但没能留下任务行」的彩种。
 *
 * 为什么需要：插行失败（比如瞬时的死锁 / 连接抖动）时，数据库里**没有行**，
 * 于是「今天已训过」的集合里也没有它 —— 下一个 tick（60 秒后）会再试一次，
 * 再失败一次…… **无限重试 + 无限告警**，而且这一轮永远推不动。
 *
 * 用进程内的记忆兜住这个循环：同一个彩种今天试过一次就不再试，
 * 让计划能继续推进到下一个彩种。跨重启会失效（可接受：
 * 重启后从头再试一次是对的）。
 */
const attemptMemory = new Map<string, { date: string; games: Set<string> }>();

function attemptedGames(planCode: string, date: string): Set<string> {
  const record = attemptMemory.get(planCode);
  if (!record || record.date !== date) {
    // ⚠ 必须把**存进 map 的那个集合**返回出去。
    // 早先这里 `set` 的是集合 A、`return` 的是集合 B ——
    // 于是 markTrainPlanGameAttempted 往 B 里 add，A 永远为空，
    // 「今天试过」的记录在当天第一次失败时丢失（被调用顺序掩盖了）。
    const games = new Set<string>();
    attemptMemory.set(planCode, { date, games });
    return games;
  }
  return record.games;
}

/** 记下「这个彩种今天试过了（但没跑成）」。 */
function markTrainPlanGameAttempted(planCode: string, gameCode: string, date: string): void {
  attemptedGames(planCode, date).add(gameCode);
}

export interface TrainPlanRunResult {
  planCode: string;
  jobUuids: string[];
  skippedGames: string[];
  /** 已经有训练在跑，本次没启动（串行闸门拦下的）。 */
  busy: boolean;
  /** 计划覆盖的彩种今天都训完了 —— 调用方可以标记「今天跑过」。 */
  completed: boolean;
  /** 启动失败（插行失败等）的彩种 —— 调用方据此告警。 */
  failedGames: string[];
}

/**
 * 按计划启动训练。
 *
 * scope='single'：只训一个彩种（由调用方指定，或取计划里的第一个彩种）。
 * scope='all'：计划覆盖的每个彩种各起一个训练任务（同一彩种已有训练在跑时跳过）。
 *   计划没限定彩种时 = 全部彩种。
 *
 * ⚠ **串行**：scope='all' 时**每次只启动一个彩种**，不是一次全开。
 *
 * 早先的写法是一个循环把 8 个彩种全部 spawn 出去 —— 那等于 8 个 LSTM 同时
 * fit：4 核机器上 CPU 与内存都会被打满（每个 LSTM 都要吃一份特征张量），
 * 训练页也不支持并发。需求是「一个训完再训下一个」。
 *
 * 现在的做法：
 *   1. 已经有训练在跑 → 这次什么都不做（busy），等它跑完；
 *   2. 否则从「今天还没训过的彩种」里取**第一个**启动；
 *   3. 全部训完 → completed=true，调用方标记「今天跑过」，明天不再触发。
 * 每分钟一次的调度 tick 会自动推进：上一个训完，下一个 tick 接着训下一个。
 */
export async function runTrainPlan(
  db: Db,
  plan: TrainPlan,
  opts: { gameCode?: string; triggerUserId?: number | null; now?: Date } = {},
): Promise<TrainPlanRunResult> {
  const jobUuids: string[] = [];
  const skippedGames: string[] = [];
  // 启动失败的彩种（插行失败等）—— 带回给调用方去发告警。
  const failedGames: string[] = [];
  const now = opts.now ?? new Date();

  // 目标彩种的确定顺序：
  //   1. 调用方指定了彩种（手动「按预设启动」）→ 就训它；
  //   2. 计划限定了彩种 → 训这些（勾选多个 = 都训）；
  //   3. 都没限定 → 全部彩种。
  //
  // 早先 scope='single' 且 games 为空时算出空列表，直接抛「训练计划没有指定彩种」
  // —— 而播种的三个预设正是这个形状，于是**周计划自动训练从来没跑起来过**
  // （每到点就抛错告警）。
  const explicitGame = opts.gameCode;
  const targets = explicitGame
    ? [explicitGame]
    : (plan.games.length > 0 ? plan.games : allGameCodes());

  if (targets.length === 0) {
    throw new Error('训练计划没有指定彩种');
  }

  // 串行闸门：有训练在跑 → 这次不动，等它跑完（下一个 tick 再来）。
  if ((await listActiveTrainJobs()).length > 0) {
    return { planCode: plan.code, jobUuids, skippedGames, busy: true, completed: false, failedGames };
  }

  // 今天已经训过的彩种（失败的也算 —— 否则失败的会被每分钟的 tick 无限重试）。
  // 调用方明确指定彩种时不过滤：那是「我就要训这个」的明确请求。
  const today = ymd(now);
  const done = explicitGame
    ? []
    : [
      ...await listTrainPlanGamesRunToday(plan.code, today),
      // 进程内记下的「试过但没留下行」的彩种（插行失败时用）。
      ...attemptedGames(plan.code, today),
    ];
  const pending = targets.filter((code) => !done.includes(code));

  if (pending.length === 0) {
    return { planCode: plan.code, jobUuids, skippedGames, busy: false, completed: true, failedGames };
  }

  const gameCode = pending[0]!;
  try {
    const { jobUuid } = await spawnTrain({
      gameCode,
      triggerUserId: opts.triggerUserId ?? null,
      epochs: plan.epochs,
      batchSize: plan.batchSize,
      // 调度器触发的记 'scheduled'，后台按钮触发的记 'manual'。
      trigger: opts.triggerUserId != null ? 'manual' : 'scheduled',
      planCode: plan.code,
    });
    jobUuids.push(jobUuid);
  } catch (error) {
    if (error instanceof TrainRunningError) {
      skippedGames.push(gameCode);
      // 被闸门拦下 → **就是** busy（早先这里报 false，调用方会误判成
      // 「正常但没启动」）。
      return { planCode: plan.code, jobUuids, skippedGames, busy: true, completed: false, failedGames };
    }
    // 其它异常（比如插行失败）：**不要**抛出去。
    //
    // 抛出去的话，tick 会记日志 + 发一次 schedule_failed 告警，然后
    // 下一个 tick（60 秒后）再来一遍 —— **无限重试 + 无限告警**，
    // 而且这一轮永远推不动（那个彩种一次都没跑成）。
    //
    // 这里把它记进「今天已试过」的集合：本轮不再重试这个彩种，
    // 让计划能继续推进到下一个彩种；失败原因写进日志。
    //
    // ⚠ 但**不能静默**：失败原因要通过 failedGames 带回给调用方，
    // 由调用方发一条告警（每天每计划一次）—— 早先在这里直接吞掉，
    // 于是「计划起不来」只剩服务端日志，运维完全不知情。
    console.error(`[train] 计划 ${plan.code} 启动 ${gameCode} 失败：`, error);
    markTrainPlanGameAttempted(plan.code, gameCode, today);
    failedGames.push(gameCode);
    return { planCode: plan.code, jobUuids, skippedGames, busy: false, completed: false, failedGames };
  }
  return { planCode: plan.code, jobUuids, skippedGames, busy: false, completed: false, failedGames };
}

export { DEFAULT_BATCH_SIZE };
