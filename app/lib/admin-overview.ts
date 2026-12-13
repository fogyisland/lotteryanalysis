import type { Db } from '../../src/lib/db/client';
import { firstRow, toMySQLDatetime } from '../../src/lib/db/util';

export interface OverviewStats {
  gameCount: number;
  drawCount: number;
  drawsLast30Days: number;
  latestDrawDate: string | null;
  latestFetchAt: string | null;
  jobsLast30Days: number;
  jobsDoneLast30Days: number;
  jobsFailedLast30Days: number;
  runningJobs: number;
  userCount: number;
  adminCount: number;
  auditCount: number;
}

/**
 * 后台总览的聚合指标。一次查询返回全部数字，避免首页打十几次 DB。
 * 「近 30 天新增」用 draw_date 判断（与页面展示口径一致，不受抓取时区影响）。
 *
 * ⚠ jobs 的时间阈值用**应用算出来的时间**（`?` 参数），不用 MySQL 的 NOW()：
 * jobs.started_at 是应用写的**本地时区**墙上时间，而 NOW() 用的是
 * **MySQL 服务器的时区** —— 两者不同步时（容器 +08、MySQL UTC）
 * 「近 30 天」会偏掉一个时区差（8 小时）。
 */
export async function queryOverviewStats(db: Db): Promise<OverviewStats> {
  const since = toMySQLDatetime(
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
  );
  const [rows] = await db.query(`
    SELECT
      (SELECT count(*) FROM games)                                        AS gameCount,
      (SELECT count(*) FROM draws)                                        AS drawCount,
      (SELECT count(*) FROM draws WHERE draw_date >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 30 DAY), '%Y-%m-%d')) AS drawsLast30Days,
      (SELECT max(draw_date) FROM draws)                                  AS latestDrawDate,
      (SELECT max(fetched_at) FROM draws)                                 AS latestFetchAt,
      (SELECT count(*) FROM jobs WHERE started_at >= ?)                   AS jobsLast30Days,
      (SELECT count(*) FROM jobs WHERE status = 'done'  AND started_at >= ?) AS jobsDoneLast30Days,
      (SELECT count(*) FROM jobs WHERE status = 'failed' AND started_at >= ?) AS jobsFailedLast30Days,
      (SELECT count(*) FROM jobs WHERE status IN ('running', 'pending'))  AS runningJobs,
      (SELECT count(*) FROM users)                                        AS userCount,
      (SELECT count(*) FROM users WHERE role = 'admin')                   AS adminCount,
      (SELECT count(*) FROM audit_log)                                    AS auditCount
  `, [since, since, since]);

  const row = firstRow<Record<string, number | string | null>>(rows);
  const num = (key: string): number => Number(row?.[key] ?? 0);
  return {
    gameCount: num('gameCount'),
    drawCount: num('drawCount'),
    drawsLast30Days: num('drawsLast30Days'),
    latestDrawDate: row?.latestDrawDate ? String(row.latestDrawDate) : null,
    latestFetchAt: row?.latestFetchAt ? String(row.latestFetchAt) : null,
    jobsLast30Days: num('jobsLast30Days'),
    jobsDoneLast30Days: num('jobsDoneLast30Days'),
    jobsFailedLast30Days: num('jobsFailedLast30Days'),
    runningJobs: num('runningJobs'),
    userCount: num('userCount'),
    adminCount: num('adminCount'),
    auditCount: num('auditCount'),
  };
}

/** 采集成功率：已完成 /（已完成 + 失败），无样本时返回 null。 */
export function successRate(stats: OverviewStats): number | null {
  const total = stats.jobsDoneLast30Days + stats.jobsFailedLast30Days;
  if (total === 0) return null;
  return Math.round((stats.jobsDoneLast30Days / total) * 100);
}
