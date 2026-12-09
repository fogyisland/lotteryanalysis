import type { Db } from '../../src/lib/db/client';
import { firstRow } from '../../src/lib/db/util';

export interface AdminDataStats {
  gameCount: number;
  drawCount: number;
  prizeTierCount: number;
  winnerRegionCount: number;
  latestDrawDate: string | null;
  latestFetchAt: string | null;
}

/** 后台数据管理页的总体概况（单次查询，避免多个往返）。 */
export async function queryDataStats(db: Db): Promise<AdminDataStats> {
  const [rows] = await db.query(`
    SELECT
      (SELECT count(*) FROM games)            AS gameCount,
      (SELECT count(*) FROM draws)            AS drawCount,
      (SELECT count(*) FROM prize_tiers)      AS prizeTierCount,
      (SELECT count(*) FROM winner_regions)   AS winnerRegionCount,
      (SELECT max(draw_date) FROM draws)      AS latestDrawDate,
      (SELECT max(fetched_at) FROM draws)     AS latestFetchAt
  `, []);
  const row = firstRow<AdminDataStats>(rows);
  return row ?? {
    gameCount: 0,
    drawCount: 0,
    prizeTierCount: 0,
    winnerRegionCount: 0,
    latestDrawDate: null,
    latestFetchAt: null,
  };
}

export interface AdminDrawRow {
  game_code: string;
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
  sales_amount: number | string | null;
  pool_amount: number | string | null;
  fetched_at: string;
  batch_id: string | null;
}

export interface AdminDrawQuery {
  gameCode?: string;
  keyword?: string;
  /** 开奖日期起（YYYY-MM-DD，含） */
  from?: string;
  /** 开奖日期止（YYYY-MM-DD，含） */
  to?: string;
  limit?: number;
  offset?: number;
}

function buildDrawWhere(options: AdminDrawQuery): { sql: string; args: Array<string | number> } {
  const where: string[] = [];
  const args: Array<string | number> = [];

  if (options.gameCode) {
    where.push('game_code = ?');
    args.push(options.gameCode);
  }
  if (options.keyword) {
    where.push('issue LIKE ?');
    args.push(`%${options.keyword}%`);
  }
  if (options.from) {
    where.push('draw_date >= ?');
    args.push(options.from);
  }
  if (options.to) {
    where.push('draw_date <= ?');
    args.push(options.to);
  }
  return { sql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '', args };
}

/**
 * 开奖记录浏览。keyword 按期号模糊匹配；所有条件都用参数化查询，
 * 不接受任何拼接进 SQL 的用户输入。
 */
export async function queryAdminDraws(db: Db, options: AdminDrawQuery = {}): Promise<AdminDrawRow[]> {
  const where = buildDrawWhere(options);
  const limit = Math.max(1, Math.min(options.limit ?? 30, 200));
  const offset = Math.max(0, options.offset ?? 0);

  const [rows] = await db.query(
    `SELECT game_code, issue, draw_date, numbers_main, numbers_special,
            sales_amount, pool_amount, fetched_at, batch_id
       FROM draws
      ${where.sql}
      ORDER BY draw_date DESC, issue DESC
      LIMIT ? OFFSET ?`,
    [...where.args, limit, offset],
  );
  return rows as AdminDrawRow[];
}

export async function countAdminDraws(db: Db, options: AdminDrawQuery = {}): Promise<number> {
  const where = buildDrawWhere(options);
  const [rows] = await db.query(
    `SELECT count(*) AS n FROM draws ${where.sql}`,
    where.args,
  );
  return Number((rows as Array<{ n: number | string }>)[0]?.n ?? 0);
}

/** CSV 导出用：不带 LIMIT，但硬性截断 10 万行防止一次性读爆内存。 */
export async function queryAdminDrawsForExport(db: Db, options: AdminDrawQuery = {}): Promise<AdminDrawRow[]> {
  const where = buildDrawWhere(options);
  const [rows] = await db.query(
    `SELECT game_code, issue, draw_date, numbers_main, numbers_special,
            sales_amount, pool_amount, fetched_at, batch_id
       FROM draws
      ${where.sql}
      ORDER BY game_code, draw_date DESC, issue DESC
      LIMIT 100000`,
    where.args,
  );
  return rows as AdminDrawRow[];
}

export interface DatabaseInfo {
  version: string;
  schemaName: string;
}

export async function queryDatabaseInfo(db: Db): Promise<DatabaseInfo> {
  const [rows] = await db.query('SELECT VERSION() AS version, DATABASE() AS schemaName', []);
  const row = firstRow<DatabaseInfo>(rows);
  return row ?? { version: 'unknown', schemaName: 'unknown' };
}
