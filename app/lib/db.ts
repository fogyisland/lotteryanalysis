import 'server-only';
import { pool } from '../../src/lib/db/client';
import {
  numberFrequencies as _coreNumberFrequencies,
  type NumberFrequencyPair,
} from '../../src/lib/analysis/frequency';
import {
  queryAdminListGames as _queryAdminListGames,
  queryRecentFetchTimesByGame as _queryRecentFetchTimesByGame,
  type GameAdminRow,
} from './admin-queries';
import { MAX_DRAW_BUCKETS, type RawTrendBucket, type TrendAggregate, type TrendGranularity } from './trend';
import { getDataShards, type ShardId } from '../../src/lib/lottery/shards';
export type { GameAdminRow } from './admin-queries';

/**
 * Web 层与 `src/lib/db/client.ts` **共用同一个懒创建连接池**。
 *
 * 为什么不再单独开一个「读池」（早先的 `readPool`）：
 *   · 它在**模块顶层**就 `createPool` —— 配置被「导入那一刻」钉死。初始化向导
 *     改完数据库连接只调 `resetPool()`（只重置写池），读池会一直连着旧库 /
 *     占位配置，直到进程重启，所有走它的页面（/app、/admin 首页、趋势、频次）
 *     全部连错库。
 *   · 它的 `connectionLimit` 只有 1：页面里的 `Promise.all([...])` 被静默降级成
 *     串行，任一条全表聚合都会卡住全站所有读。
 *
 * 现在复用同一个池：懒创建（配置改了立刻生效）、`resetPool()` 一处重置、
 * 连接数由 `MYSQL_POOL_SIZE`（默认 10）统一控制 —— 总连接数反而比
 * 「写 10 + 读 1」少一条。
 *
 * SECURITY: 这里不在应用层强制只读（mysql2 没有只读连接这种 ergonomics）。
 * 生产部署应给这个 MySQL 账号只授予业务需要的最小权限（SELECT / INSERT /
 * UPDATE / DELETE），而不是 GRANT ALL。
 */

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

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

export async function listGames(): Promise<GameRow[]> {
  const [rows] = await pool.query(
    'SELECT code, name, source, first_issue_date FROM games ORDER BY code',
  );
  return rows as GameRow[];
}

export async function getGame(code: string): Promise<GameRow | undefined> {
  const [rows] = await pool.query(
    'SELECT code, name, source, first_issue_date FROM games WHERE code = ?',
    [code],
  );
  return (rows as GameRow[])[0];
}

/** 汇总列：单彩种（gameSummary）与全部彩种（gameSummaries）共用同一套口径。 */
const SUMMARY_SELECT = `
      game_code,
      count(*) AS count,
      min(draw_date) AS first_date,
      max(draw_date) AS last_date,
      sum(sales_amount) AS total_sales,
      sum(pool_amount) AS total_pool,
      avg(sales_amount) AS avg_sales`;

/**
 * ⚠ SUM()/AVG() 在 MySQL 里是 DECIMAL，mysql2 **以字符串**返回（保精度）。
 * 直接 `as DrawSummary` 会让 `acc.sales += row.total_sales` 变成字符串拼接
 * （「数据中心」累计销售额曾因此渲染成 1.026e+99 亿），必须显式转数字。
 */
function toDrawSummary(row: Record<string, unknown>): DrawSummary {
  return {
    game_code: String(row.game_code),
    count: Number(row.count ?? 0),
    first_date: row.first_date === null || row.first_date === undefined ? null : String(row.first_date),
    last_date: row.last_date === null || row.last_date === undefined ? null : String(row.last_date),
    total_sales: toNumberOrNull(row.total_sales),
    total_pool: toNumberOrNull(row.total_pool),
    avg_sales: toNumberOrNull(row.avg_sales),
  };
}

export async function gameSummary(code: string): Promise<DrawSummary | undefined> {
  const [rows] = await pool.query(
    `SELECT ${SUMMARY_SELECT}
    FROM draws WHERE game_code = ?`,
    [code],
  );
  const row = (rows as Array<Record<string, unknown>>)[0];
  return row ? toDrawSummary(row) : undefined;
}

/**
 * 全部彩种的汇总，**一次 GROUP BY** 查完。
 *
 * 个人空间首页与数据中心列表都要「每个彩种一行汇总」；逐个调 `gameSummary`
 * 是 8 次全表聚合（每个彩种一次 count/min/max/sum/avg），在只有一个连接时
 * 还会完全串行。这里一次查完，没有开奖记录的彩种不会出现在结果里 ——
 * 与 `gameSummary` 对空彩种返回 `count = 0` 相比，调用方用 `?? 0` 兜底后
 * 展示完全一致。
 */
export async function gameSummaries(): Promise<Map<string, DrawSummary>> {
  const [rows] = await pool.query(
    `SELECT ${SUMMARY_SELECT}
    FROM draws GROUP BY game_code`,
  );
  const summaries = new Map<string, DrawSummary>();
  for (const row of rows as Array<Record<string, unknown>>) {
    summaries.set(String(row.game_code), toDrawSummary(row));
  }
  return summaries;
}

export async function recentDraws(code: string, limit = 30): Promise<DrawRow[]> {
  const [rows] = await pool.query(
    `SELECT * FROM draws WHERE game_code = ?
    ORDER BY draw_date DESC, issue DESC LIMIT ?`,
    [code, limit],
  );
  return rows as DrawRow[];
}

/**
 * 按数据分片取开奖记录（默认现行分片）。
 *
 * 分片边界来自彩种目录（src/lib/lottery/shards.ts），不在数据库里，
 * 所以这里把分片翻译成日期条件再查。
 */
export async function listShardDraws(
  code: string,
  shard: ShardId = 'current',
  limit = 30,
  offset = 0,
): Promise<DrawRow[]> {
  const def = getDataShards(code).find((s) => s.id === shard);
  const where: string[] = ['game_code = ?'];
  const args: Array<string | number> = [code];
  if (def?.from) {
    where.push('draw_date >= ?');
    args.push(def.from);
  }
  if (def?.to) {
    where.push('draw_date < ?');
    args.push(def.to);
  }
  const safeLimit = Math.max(1, Math.min(limit, 200));
  const safeOffset = Math.max(0, offset);
  const [rows] = await pool.query(
    `SELECT * FROM draws WHERE ${where.join(' AND ')}
    ORDER BY draw_date DESC, issue DESC LIMIT ? OFFSET ?`,
    [...args, safeLimit, safeOffset],
  );
  return rows as DrawRow[];
}

/** 按数据分片统计开奖期数。 */
export async function countShardDraws(code: string, shard: ShardId = 'current'): Promise<number> {
  const def = getDataShards(code).find((s) => s.id === shard);
  const where: string[] = ['game_code = ?'];
  const args: Array<string | number> = [code];
  if (def?.from) {
    where.push('draw_date >= ?');
    args.push(def.from);
  }
  if (def?.to) {
    where.push('draw_date < ?');
    args.push(def.to);
  }
  const [rows] = await pool.query(
    `SELECT count(*) AS n FROM draws WHERE ${where.join(' AND ')}`,
    args,
  );
  return Number((rows as Array<{ n: number | string }>)[0]?.n ?? 0);
}

/**
 * 趋势页的聚合键表达式。与 `app/lib/trend.ts` 的 `bucketKey` / `describeBucket`
 * 对应：SQL 只产出 key 与聚合值，展示文案在 JS 里拼。
 */
const TREND_KEY_SQL: Record<TrendGranularity, string> = {
  year: 'LEFT(draw_date, 4)',
  month: 'LEFT(draw_date, 7)',
  draw: "CONCAT(draw_date, '#', issue)",
};

function pushTrendRange(
  where: string[],
  params: Array<string | number>,
  from: string | null,
  toExclusive: string | null,
): void {
  if (from !== null) {
    where.push('draw_date >= ?');
    params.push(from);
  }
  if (toExclusive !== null) {
    where.push('draw_date < ?');
    params.push(toExclusive);
  }
}

/**
 * MySQL 的 SUM(...) / AVG(...) 走 DECIMAL，mysql2 默认把它当字符串返回；
 * 不转成 number 的话，后续的加减会变成字符串拼接。
 */
function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * 按年/月/期聚合销售额与奖池。
 *
 * 区间是半开的 `draw_date >= from AND draw_date < toExclusive`，直接命中
 * `idx_draws_date (game_code, draw_date)`；调用方已把区间对齐到粒度边界。
 *
 * 「按期」粒度最多返回最近 `MAX_DRAW_BUCKETS` 期：数据源可能有几千期，
 * 全量塞给图表既慢又没有可读性，聚合汇总另走 `queryTrendAggregate`。
 */
export async function queryTrendBuckets(
  code: string,
  granularity: TrendGranularity,
  from: string | null,
  toExclusive: string | null,
): Promise<RawTrendBucket[]> {
  const keySql = TREND_KEY_SQL[granularity];
  const where = ['game_code = ?'];
  const params: Array<string | number> = [code];
  pushTrendRange(where, params, from, toExclusive);

  const drawLimit = granularity === 'draw' ? MAX_DRAW_BUCKETS : null;
  const inner = `
    SELECT
      ${keySql} AS bucket_key,
      COUNT(*) AS draw_count,
      SUM(sales_amount) AS sales_total,
      SUM(CASE WHEN sales_amount IS NULL THEN 0 ELSE 1 END) AS sales_count,
      AVG(pool_amount) AS pool_avg,
      MAX(pool_amount) AS pool_max,
      SUM(CASE WHEN pool_amount IS NULL THEN 0 ELSE 1 END) AS pool_count
    FROM draws
    WHERE ${where.join(' AND ')}
    GROUP BY ${keySql}
    ORDER BY bucket_key ${drawLimit === null ? 'ASC' : 'DESC'}`;

  const sql = drawLimit === null
    ? inner
    : `SELECT * FROM (${inner} LIMIT ?) AS recent ORDER BY recent.bucket_key ASC`;
  const [rows] = await pool.query(sql, drawLimit === null ? params : [...params, drawLimit]);

  return (rows as Array<Record<string, unknown>>).map((row) => ({
    key: String(row.bucket_key),
    drawCount: Number(row.draw_count ?? 0),
    salesTotalCents: toNumberOrNull(row.sales_total),
    salesCount: Number(row.sales_count ?? 0),
    avgPoolCents: toNumberOrNull(row.pool_avg),
    maxPoolCents: toNumberOrNull(row.pool_max),
    poolCount: Number(row.pool_count ?? 0),
  }));
}

/** 整个所选区间的精确汇总；不受「按期」粒度数据点上限影响。 */
export async function queryTrendAggregate(
  code: string,
  from: string | null,
  toExclusive: string | null,
): Promise<TrendAggregate> {
  const where = ['game_code = ?'];
  const params: Array<string | number> = [code];
  pushTrendRange(where, params, from, toExclusive);

  const [rows] = await pool.query(
    `SELECT
      COUNT(*) AS draw_count,
      SUM(sales_amount) AS total_sales,
      SUM(CASE WHEN sales_amount IS NULL THEN 0 ELSE 1 END) AS sales_count,
      AVG(pool_amount) AS avg_pool,
      MAX(pool_amount) AS max_pool
    FROM draws
    WHERE ${where.join(' AND ')}`,
    params,
  );

  const row = (rows as Array<Record<string, unknown>>)[0] ?? {};
  return {
    drawCount: Number(row.draw_count ?? 0),
    salesCount: Number(row.sales_count ?? 0),
    totalSalesCents: toNumberOrNull(row.total_sales),
    avgPoolCents: toNumberOrNull(row.avg_pool),
    maxPoolCents: toNumberOrNull(row.max_pool),
  };
}

/**
 * 主号 + 特别号频次，**一次查询**扫完该彩种的历史（委托给
 * src/lib/analysis/frequency.ts 的实现，便于单测）。
 *
 * 号码以 TEXT 存储，前导零（如 "02"）会被保留；`mainMin` / `mainMax` 是主号
 * 闭区间，来自彩票目录：双色球 1–33、七乐彩 1–30、快乐8 1–80、大乐透 1–35、
 * 3D/排列3/排列5/七星彩 0–9。数字型彩种的 0 必须显式传进来，否则 0 永远不
 * 会被统计。`specialRange` 为 null = 该彩种没有特别号。
 */
export async function numberFrequencies(
  code: string,
  mainMin: number,
  mainMax: number,
  specialRange: { min: number; max: number } | null,
): Promise<NumberFrequencyPair> {
  return _coreNumberFrequencies(pool, code, { min: mainMin, max: mainMax }, specialRange);
}

/** 后台首页列表：每个彩种 + 上次采集时间 + 库内期数 */
export async function adminListGames(): Promise<GameAdminRow[]> {
  return _queryAdminListGames(pool);
}

/**
 * 多个彩种各自最近 N 次采集时间（按 fetched_at 去重），**一次查询**取回。
 *
 * 后台首页原本是「每个彩种一条 GROUP BY」——8 个彩种 8 次全表分组；这里用
 * `IN (?)` 一次查完，再在 JS 里按彩种截前 N 条。
 */
export async function recentFetchTimesByGame(
  codes: readonly string[],
  limit = 5,
): Promise<Map<string, { fetched_at: string; issues: number }[]>> {
  return _queryRecentFetchTimesByGame(pool, codes, limit);
}