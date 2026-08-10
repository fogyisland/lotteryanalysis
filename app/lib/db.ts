import 'server-only';
import Database from 'better-sqlite3';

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
 * mainCount 决定号码范围（双色球 33 / 3D 10 / 七乐彩 30 / 快乐8 80 / 大乐透 35 / 排列3/5 各 10 / 七星彩 14）。
 */
export function mainNumberFrequency(code: string, maxNumber: number): NumberFrequency[] {
  const rows = open().prepare(`
    SELECT numbers_main, draw_date FROM draws WHERE game_code = ? ORDER BY draw_date DESC
  `).all(code) as { numbers_main: string; draw_date: string }[];

  // 累计所有期的主号码；号码范围限定 [1, maxNumber]，过滤超出范围的（保险）。
  const counts = new Map<string, { count: number; last_seen: string | null }>();
  for (let n = 1; n <= maxNumber; n++) counts.set(String(n).padStart(2, '0'), { count: 0, last_seen: null });

  for (const r of rows) {
    const nums: string[] = JSON.parse(r.numbers_main);
    for (const num of nums) {
      const key = String(num).padStart(2, '0');
      const cell = counts.get(key);
      if (!cell) continue;
      cell.count++;
      if (cell.last_seen === null) cell.last_seen = r.draw_date;
    }
  }

  return [...counts.entries()]
    .map(([number, v]) => ({ number, count: v.count, last_seen: v.last_seen }))
    .sort((a, b) => Number(a.number) - Number(b.number));
}
