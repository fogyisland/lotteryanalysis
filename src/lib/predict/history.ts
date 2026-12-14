// 个人预测历史。
//
// 每次登录用户在预测页成功运行一次预测，就把「当时的参数 + 结果快照」落库：
// - config：WeightConfig 原样保存，回看时能知道用了哪套权重/温度/复式；
// - summary：列表页要展示的轻量摘要（前几组组合 + 特别号），避免列表页
//   反序列化整份结果；
// - result：完整 PredictResponse，详情页直接复用 PredictOutput 渲染。
//
// 为什么不重跑：历史数据会随采集增长，重跑同一参数也会得到不同结果。
// 存快照才能保证「当时看到的就是当时算的」。
//
// 保留策略：每个用户只保留最近 MAX_PREDICT_HISTORY 条，写入后立即裁剪，
// 避免表无限增长。写入失败不应影响预测本身，调用方负责兜底。

import type { Db } from '../db/client';
import type { GameCode } from '../../../app/lib/games';
import type { PredictResult, TopCombination, WeightConfig } from './types';

/** 每个用户保留的预测历史条数。 */
export const MAX_PREDICT_HISTORY = 200;

/** 列表页展示的组合摘要（只保留前若干组）。 */
export interface PredictRunSummaryCombo {
  combo: number[];
  special?: number[];
}

export interface PredictRunSummaryPayload {
  combos: PredictRunSummaryCombo[];
  specialTopPicks: number[] | null;
}

export interface PredictRunListItem {
  id: number;
  gameCode: string;
  weightMode: string;
  createdAt: string;
  summary: PredictRunSummaryPayload;
  /** 这次预测针对的期号（老记录没有 → null）。 */
  targetIssue: string | null;
  /** 目标期的预计开奖日期。 */
  targetDrawDate: string | null;
}

export interface PredictRunDetail extends PredictRunListItem {
  config: WeightConfig;
  result: PredictResult;
}

/** 摘要里保留的组合数量：列表页只显示前几组，完整结果在详情页。 */
const SUMMARY_COMBO_LIMIT = 3;

function buildSummary(result: PredictResult): PredictRunSummaryPayload {
  const combos: PredictRunSummaryCombo[] = result.topCombinations
    .slice(0, SUMMARY_COMBO_LIMIT)
    .map((combo: TopCombination) => ({
      combo: combo.combo,
      ...(combo.special && combo.special.length > 0 ? { special: combo.special } : {}),
    }));

  return {
    combos,
    specialTopPicks: result.special ? result.special.topPicks : null,
  };
}

function parseSummary(raw: unknown): PredictRunSummaryPayload {
  const fallback: PredictRunSummaryPayload = { combos: [], specialTopPicks: null };
  if (typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<PredictRunSummaryPayload>;
    const combos = Array.isArray(parsed.combos)
      ? parsed.combos
          .filter((combo) => Array.isArray(combo?.combo))
          .map((combo) => ({
            combo: combo.combo.map(Number).filter((n) => Number.isFinite(n)),
            ...(Array.isArray(combo.special)
              ? { special: combo.special.map(Number).filter((n) => Number.isFinite(n)) }
              : {}),
          }))
      : [];
    const specialTopPicks = Array.isArray(parsed.specialTopPicks)
      ? parsed.specialTopPicks.map(Number).filter((n) => Number.isFinite(n))
      : null;
    return { combos, specialTopPicks };
  } catch (e) {
    console.warn('[predict-history] summary JSON 解析失败，按空摘要处理：', e);
    return fallback;
  }
}

/** MySQL DATETIME（mysql2 默认返回 Date）统一格式化成 "YYYY-MM-DD HH:MM:SS"。 */
function formatDateTime(value: unknown): string {
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }
  return value === null || value === undefined ? '' : String(value);
}

/**
 * 保存一次预测历史，随后按 MAX_PREDICT_HISTORY 裁剪该用户的旧记录。
 *
 * 返回新记录 id，供 action 回传前端展示「已保存」入口。
 */
export async function savePredictRun(
  db: Db,
  input: {
    userId: number;
    gameCode: GameCode;
    config: WeightConfig;
    result: PredictResult;
  },
): Promise<number> {
  const summary = buildSummary(input.result);
  const target = input.result.target ?? null;
  const [inserted] = await db.query(
    `INSERT INTO predict_runs
       (user_id, game_code, weight_mode, config, summary, result, target_issue, target_draw_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.userId,
      input.gameCode,
      input.config.mode,
      JSON.stringify(input.config),
      JSON.stringify(summary),
      JSON.stringify(input.result),
      target?.issue ?? null,
      target?.drawDate ?? null,
    ],
  );
  const insertId = (inserted as { insertId: number }).insertId;
  await trimPredictRuns(db, input.userId);
  return insertId;
}

/**
 * 只保留该用户最近 `keep` 条，删除多出来的旧记录。
 *
 * 先查第 keep+1 条（存在即说明超限），再按 id <= cutoff 批量删除；
 * 用 id 而不是 created_at 比较，避免同一秒内多条记录排序不稳定。
 */
export async function trimPredictRuns(
  db: Db,
  userId: number,
  keep: number = MAX_PREDICT_HISTORY,
): Promise<number> {
  const safeKeep = Math.max(1, Math.floor(keep));
  const [rows] = await db.query(
    `SELECT id FROM predict_runs WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?`,
    [userId, safeKeep],
  );
  const cutoff = (rows as Array<{ id: number }>)[0]?.id;
  if (cutoff === undefined) return 0;

  const [deleted] = await db.query(
    `DELETE FROM predict_runs WHERE user_id = ? AND id <= ?`,
    [userId, cutoff],
  );
  return (deleted as { affectedRows: number }).affectedRows;
}

/** 拼筛选条件，列表与计数共用 —— 两处 where 必须完全一致，否则分页会错位。 */
function buildWhere(userId: number, gameCode?: string): {
  where: string;
  params: Array<string | number>;
} {
  const params: Array<string | number> = [userId];
  let where = 'user_id = ?';
  if (gameCode) {
    where += ' AND game_code = ?';
    params.push(gameCode);
  }
  return { where, params };
}

/**
 * 列表页查询：按 id 倒序，附带解析好的摘要。
 *
 * `offset` 用于分页；`limit` 上限 200 与裁剪上限一致 —— 一次翻页没必要超过保留总量。
 */
export async function listPredictRuns(
  db: Db,
  userId: number,
  opts: { limit?: number; offset?: number; gameCode?: string } = {},
): Promise<PredictRunListItem[]> {
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const { where, params } = buildWhere(userId, opts.gameCode);

  const [rows] = await db.query(
    `SELECT id, game_code, weight_mode, summary, created_at, target_issue, target_draw_date
       FROM predict_runs
      WHERE ${where}
      ORDER BY id DESC
      LIMIT ?, ?`,
    [...params, offset, limit],
  );

  return (rows as Array<Record<string, unknown>>).map((row) => ({
    id: Number(row.id),
    gameCode: String(row.game_code),
    weightMode: String(row.weight_mode),
    createdAt: formatDateTime(row.created_at),
    summary: parseSummary(row.summary),
    targetIssue: row.target_issue === null || row.target_issue === undefined
      ? null
      : String(row.target_issue),
    targetDrawDate: row.target_draw_date === null || row.target_draw_date === undefined
      ? null
      : String(row.target_draw_date),
  }));
}

/**
 * 计数查询：与 listPredictRuns 同一套筛选条件，供分页与「共 N 条」文案使用。
 *
 * COUNT(*) 走 MySQL 返回字符串（DECIMAL/BIGINT 场景），这里统一转 number。
 */
export async function countPredictRuns(
  db: Db,
  userId: number,
  opts: { gameCode?: string } = {},
): Promise<number> {
  const { where, params } = buildWhere(userId, opts.gameCode);
  const [rows] = await db.query(
    `SELECT COUNT(*) AS total FROM predict_runs WHERE ${where}`,
    params,
  );
  const raw = (rows as Array<Record<string, unknown>>)[0]?.total;
  const total = Number(raw);
  return Number.isFinite(total) && total > 0 ? total : 0;
}

/**
 * 详情查询：按 id + user_id 双条件，确保只能读到自己的记录。
 * config / result 解析失败时返回 null（宁可 404，也不要渲染半份数据）。
 */
export async function getPredictRun(
  db: Db,
  userId: number,
  id: number,
): Promise<PredictRunDetail | null> {
  if (!Number.isInteger(id) || id <= 0) return null;

  const [rows] = await db.query(
    `SELECT id, game_code, weight_mode, summary, config, result, created_at,
            target_issue, target_draw_date
       FROM predict_runs
      WHERE id = ? AND user_id = ?
      LIMIT 1`,
    [id, userId],
  );
  const row = (rows as Array<Record<string, unknown>>)[0];
  if (!row) return null;

  try {
    const config = JSON.parse(String(row.config)) as WeightConfig;
    const result = JSON.parse(String(row.result)) as PredictResult;
    if (!result || result.ok !== true) return null;
    return {
      id: Number(row.id),
      gameCode: String(row.game_code),
      weightMode: String(row.weight_mode),
      createdAt: formatDateTime(row.created_at),
      summary: parseSummary(row.summary),
      targetIssue: row.target_issue === null || row.target_issue === undefined
        ? null
        : String(row.target_issue),
      targetDrawDate: row.target_draw_date === null || row.target_draw_date === undefined
        ? null
        : String(row.target_draw_date),
      config,
      result,
    };
  } catch (e) {
    console.warn(`[predict-history] 记录 ${id} 的 config/result 解析失败：`, e);
    return null;
  }
}
