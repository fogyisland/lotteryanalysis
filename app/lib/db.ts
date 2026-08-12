import 'server-only';
import { createPool, type Pool } from 'mysql2/promise';
import { getPoolConfig } from '../../src/lib/db/config';
import { mainNumberFrequency as _coreFrequency } from '../../src/lib/analysis/frequency';
import { queryAdminListGames as _queryAdminListGames, queryRecentFetchTimes as _queryRecentFetchTimes, type GameAdminRow } from './admin-queries';
export type { GameAdminRow } from './admin-queries';

/**
 * Web-tier MySQL read pool.
 *
 * This is a separate pool from the writer pool in `src/lib/db/client.ts`
 * because web reads are a different workload (many concurrent RSC fetches,
 * possibly from edge nodes) and benefit from their own connectionLimit.
 * `connectionLimit: 1` here is intentional — the Next.js server is the only
 * consumer and request handling is serial within a request, so one shared
 * connection is enough; raise the limit if a future code path starts
 * running concurrent reads inside a single request.
 *
 * SECURITY: this code does NOT enforce read-only at the application layer.
 * Production deployments should GRANT only SELECT on this MySQL user, since
 * a privilege-escalation bug or future code path could otherwise write
 * through it. (SQLite era was strict readonly via `{readonly: true,
 * fileMustExist: true}`; mysql2 has no equivalent ergonomic flag.)
 */
const readPool: Pool = createPool({ ...getPoolConfig(), connectionLimit: 1 });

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

export async function listGames(): Promise<GameRow[]> {
  const [rows] = await readPool.query(
    'SELECT code, name, source, first_issue_date FROM games ORDER BY code',
  );
  return rows as GameRow[];
}

export async function getGame(code: string): Promise<GameRow | undefined> {
  const [rows] = await readPool.query(
    'SELECT code, name, source, first_issue_date FROM games WHERE code = ?',
    [code],
  );
  return (rows as GameRow[])[0];
}

export async function gameSummary(code: string): Promise<DrawSummary | undefined> {
  const [rows] = await readPool.query(
    `SELECT
      game_code,
      count(*) AS count,
      min(draw_date) AS first_date,
      max(draw_date) AS last_date,
      sum(sales_amount) AS total_sales,
      sum(pool_amount) AS total_pool,
      avg(sales_amount) AS avg_sales
    FROM draws WHERE game_code = ?`,
    [code],
  );
  return (rows as DrawSummary[])[0];
}

export async function recentDraws(code: string, limit = 30): Promise<DrawRow[]> {
  const [rows] = await readPool.query(
    `SELECT * FROM draws WHERE game_code = ?
    ORDER BY draw_date DESC, issue DESC LIMIT ?`,
    [code, limit],
  );
  return rows as DrawRow[];
}

/** 按年份聚合，给趋势图用 */
export async function yearlyStats(code: string): Promise<YearBucket[]> {
  // YEAR(draw_date) on a VARCHAR ISO-8601 column: MySQL parses the leading
  // 4 chars of "YYYY-MM-DD..." as the year. Equivalent to the SQLite era's
  // `CAST(substr(draw_date, 1, 4) AS INTEGER)` without the cast ceremony.
  const [rows] = await readPool.query(
    `SELECT
      YEAR(draw_date) AS year,
      count(*) AS count,
      sum(sales_amount) AS total_sales,
      avg(pool_amount) AS avg_pool
    FROM draws WHERE game_code = ?
    GROUP BY year ORDER BY year`,
    [code],
  );
  return rows as YearBucket[];
}

/**
 * 主号码频次统计。号码以 TEXT 存储，前导零（如 "02"）会被保留。
 * 委托给 src/lib/analysis/frequency.ts 的纯函数实现，便于单测。
 * mainCount 决定号码范围（双色球 33 / 3D 10 / 七乐彩 30 / 快乐8 80 / 大乐透 35 / 排列3/5 各 10 / 七星彩 14）。
 *
 * Task 3 note: _coreFrequency is still synchronous SQLite in mainNumberFrequency
 * (Task 5 owns its async signature change). Calling `await _coreFrequency(...)`
 * here makes Task 5 a mechanical edit — the file will not type-check until
 * Task 5 reconciles the inner function's signature.
 */
export async function mainNumberFrequency(code: string, maxNumber: number): Promise<NumberFrequency[]> {
  return _coreFrequency(readPool, code, maxNumber);
}

/** 后台首页列表：每个彩种 + 上次采集时间 + 库内期数 */
export async function adminListGames(): Promise<GameAdminRow[]> {
  return _queryAdminListGames(readPool);
}

/** 单彩种最近 N 次采集时间（按 fetched_at 去重取最新一期） */
export async function recentFetchTimes(code: string, limit = 5): Promise<{ fetched_at: string; issues: number }[]> {
  return _queryRecentFetchTimes(readPool, code, limit);
}