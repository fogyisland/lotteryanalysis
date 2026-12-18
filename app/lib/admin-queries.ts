import type { Db } from '../../src/lib/db/client';

export interface GameAdminRow {
  code: string;
  name: string;
  source: string;
  first_issue_date: string | null;
  count: number;
  last_draw_date: string | null;
  last_fetched_at: string | null;
}

function toTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/**
 * 后台首页列表：每个彩种 + 上次采集时间 + 库内期数。
 *
 * 早先是 3 个相关子查询（count / max(draw_date) / max(fetched_at)）——
 * 8 个彩种就是 24 次对该彩种全部分行的扫描。改成 `LEFT JOIN draws` +
 * `GROUP BY`：每个彩种的行只扫一遍，没有开奖记录的彩种也保留（count = 0）。
 *
 * GROUP BY 列出全部非聚合列：不依赖 MySQL 对「主键函数依赖」的识别，
 * 任何 sql_mode（含 ONLY_FULL_GROUP_BY）下都合法。
 */
export async function queryAdminListGames(db: Db): Promise<GameAdminRow[]> {
  const [rows] = await db.query(`
    SELECT
      g.code, g.name, g.source, g.first_issue_date,
      count(d.issue) AS count,
      max(d.draw_date) AS last_draw_date,
      max(d.fetched_at) AS last_fetched_at
    FROM games g
    LEFT JOIN draws d ON d.game_code = g.code
    GROUP BY g.code, g.name, g.source, g.first_issue_date
    ORDER BY g.code
  `, []);
  return (rows as Array<Record<string, unknown>>).map((row) => ({
    code: String(row.code),
    name: String(row.name),
    source: String(row.source),
    first_issue_date: toTextOrNull(row.first_issue_date),
    // count(*) 是 BIGINT：mysql2 默认给 number，但显式转一次更稳（下面几处同理）。
    count: Number(row.count ?? 0),
    last_draw_date: toTextOrNull(row.last_draw_date),
    last_fetched_at: toTextOrNull(row.last_fetched_at),
  }));
}

/** 单彩种最近 N 次采集时间（按 fetched_at 去重取最新一期） */
export async function queryRecentFetchTimes(
  db: Db,
  code: string,
  limit = 5,
): Promise<{ fetched_at: string; issues: number }[]> {
  const [rows] = await db.query(`
    SELECT fetched_at, count(*) AS issues
    FROM draws WHERE game_code = ?
    GROUP BY fetched_at
    ORDER BY fetched_at DESC LIMIT ?
  `, [code, limit]);
  return (rows as Array<{ fetched_at: string; issues: number | string }>).map((row) => ({
    fetched_at: row.fetched_at,
    issues: Number(row.issues),
  }));
}

/**
 * 多个彩种各自最近 N 次采集时间，**一次查询**取回。
 *
 * 后台首页要展示每个彩种的采集记录；逐个调 `queryRecentFetchTimes` 是
 * N 条 `GROUP BY fetched_at`（N = 彩种数），每条都要把该彩种全部行分组一遍。
 * 这里用 `IN (?)` 一次查完，再按彩种截前 N 条 —— 分组只做一遍。
 *
 * 返回 Map：没有开奖记录的彩种不会出现在 Map 里（调用方按「无记录」处理）。
 */
export async function queryRecentFetchTimesByGame(
  db: Db,
  codes: readonly string[],
  limit = 5,
): Promise<Map<string, { fetched_at: string; issues: number }[]>> {
  const result = new Map<string, { fetched_at: string; issues: number }[]>();
  if (codes.length === 0) return result;

  const [rows] = await db.query(`
    SELECT game_code, fetched_at, count(*) AS issues
    FROM draws WHERE game_code IN (?)
    GROUP BY game_code, fetched_at
    ORDER BY game_code, fetched_at DESC
  `, [[...codes]]);

  for (const row of rows as Array<{ game_code: string; fetched_at: string; issues: number | string }>) {
    const list = result.get(row.game_code) ?? [];
    // ORDER BY 已保证每个彩种内 fetched_at 降序：先到的是最近的，够 N 条就丢。
    if (list.length >= limit) continue;
    list.push({ fetched_at: row.fetched_at, issues: Number(row.issues) });
    result.set(row.game_code, list);
  }
  return result;
}
