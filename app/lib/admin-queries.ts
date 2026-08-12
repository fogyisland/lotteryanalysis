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

/** 后台首页列表：每个彩种 + 上次采集时间 + 库内期数 */
export async function queryAdminListGames(db: Db): Promise<GameAdminRow[]> {
  const [rows] = await db.query(`
    SELECT
      g.code, g.name, g.source, g.first_issue_date,
      (SELECT count(*) FROM draws d WHERE d.game_code = g.code) AS count,
      (SELECT max(draw_date) FROM draws d WHERE d.game_code = g.code) AS last_draw_date,
      (SELECT max(fetched_at) FROM draws d WHERE d.game_code = g.code) AS last_fetched_at
    FROM games g
    ORDER BY g.code
  `, []);
  return rows as GameAdminRow[];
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
  return rows as { fetched_at: string; issues: number }[];
}
