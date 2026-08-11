import 'server-only';
import Database from 'better-sqlite3';
import { mainNumberFrequency as _coreFrequency } from '../../src/lib/analysis/frequency.js';
import { queryAdminListGames as _queryAdminListGames, queryRecentFetchTimes as _queryRecentFetchTimes, type GameAdminRow } from './admin-queries.js';
export type { GameAdminRow } from './admin-queries.js';

const DB_PATH = process.env.LOTTERY_DB ?? 'data/lottery.db';

let cached: Database.Database | null = null;

function open(): Database.Database {
  if (cached) return cached;
  cached = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  cached.pragma('journal_mode = WAL');
  return cached;
}

export interface GameRow {
  code: string;
  name: string;
  source: string;
  first_issue_date: string | null;
}

export interface DrawRow {
  game_code: string;
  issue: string;
  draw_date: string;
  numbers_main: string;       // JSON 字符串，由调用方 parse
  numbers_special: string;
  sales_amount: number | null;
  pool_amount: number | null;
  source_ref: string | null;
  fetched_at: string;
}

export interface DrawSummary {
  game_code: string;
  count: number;
  first_date: string | null;
  last_date: string | null;
  total_sales: number | null;  // 分
  total_pool: number | null;
  avg_sales: number | null;
}

export interface YearBucket {
  year: number;
  count: number;
  total_sales: number | null;
  avg_pool: number | null;
}

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

export function listGames(): GameRow[] {
  return open().prepare('SELECT code, name, source, first_issue_date FROM games ORDER BY code').all() as GameRow[];
}

export function getGame(code: string): GameRow | undefined {
  return open().prepare('SELECT code, name, source, first_issue_date FROM games WHERE code = ?').get(code) as GameRow | undefined;
}

export function gameSummary(code: string): DrawSummary | undefined {
  return open().prepare(`
    SELECT
      game_code,
      count(*) AS count,
      min(draw_date) AS first_date,
      max(draw_date) AS last_date,
      sum(sales_amount) AS total_sales,
      sum(pool_amount) AS total_pool,
      avg(sales_amount) AS avg_sales
    FROM draws WHERE game_code = ?
  `).get(code) as DrawSummary | undefined;
}

export function recentDraws(code: string, limit = 30): DrawRow[] {
  return open().prepare(`
    SELECT * FROM draws WHERE game_code = ?
    ORDER BY draw_date DESC, issue DESC LIMIT ?
  `).all(code, limit) as DrawRow[];
}

/** 按年份聚合，给趋势图用 */
export function yearlyStats(code: string): YearBucket[] {
  return open().prepare(`
    SELECT
      CAST(substr(draw_date, 1, 4) AS INTEGER) AS year,
      count(*) AS count,
      sum(sales_amount) AS total_sales,
      avg(pool_amount) AS avg_pool
    FROM draws WHERE game_code = ?
    GROUP BY year ORDER BY year
  `).all(code) as YearBucket[];
}

/**
 * 主号码频次统计。号码以 TEXT 存储，前导零（如 "02"）会被保留。
 * 委托给 src/lib/analysis/frequency.ts 的纯函数实现，便于单测。
 * mainCount 决定号码范围（双色球 33 / 3D 10 / 七乐彩 30 / 快乐8 80 / 大乐透 35 / 排列3/5 各 10 / 七星彩 14）。
 */
export function mainNumberFrequency(code: string, maxNumber: number): NumberFrequency[] {
  return _coreFrequency(open(), code, maxNumber);
}

/** 后台首页列表：每个彩种 + 上次采集时间 + 库内期数 */
export function adminListGames(): GameAdminRow[] {
  return _queryAdminListGames(open());
}

/** 单彩种最近 N 次采集时间（按 fetched_at 去重取最新一期） */
export function recentFetchTimes(code: string, limit = 5): { fetched_at: string; issues: number }[] {
  return _queryRecentFetchTimes(open(), code, limit);
}

