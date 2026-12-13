// MySQL 5.7 rejects ISO 8601 `T` format with ER_TRUNCATED_WRONG_VALUE; ISO 8601 is what
// `new Date().toISOString()` produces. The slice(0, 19) drops the milliseconds and `Z`;
// replace('T', ' ') matches MySQL's expected 'YYYY-MM-DD HH:MM:SS' format. Millisecond
// precision is lossy but jobs.finished_at is human-readable wall-clock, not measurement.
//
// ⚠ 关键是**时区**：ISO 串是 UTC 时刻，而 DATETIME 列存的是「墙上时间」。
// 这里统一转成**本地时区**再落库 —— 应用里所有时间戳必须落在同一个时区里。
//
// 为什么不直接截 ISO 串（= UTC）：那会出现三个时区混用 ——
//   · finished_at / started_at：应用的**本地**墙上时间（本文件）
//   · 其它列（users.last_login_at、settings.updated_at…）：MySQL 的 NOW()
//     （= MySQL 服务器时区）—— 这些列**只跟 NOW() 比**，所以自洽 ✓
//   · 「今天训过」的判定：应用的**本地**日期（ymd(now)）
// 在「MySQL 在 UTC、容器在 Asia/Shanghai」这种最常见的组合下，
// 每天 00:00–08:00 这段窗口里 DATE(started_at) 永远不等于本地日期
// → 「今天已训过」判定失效 → 周计划反复重训同一个彩种，其余彩种轮不到。
//
// ⚠ 规矩：**凡是应用写的时间戳，一律用本函数**（本地墙上时间）；
// **凡是 MySQL 写的时间戳，一律用 NOW()** ——
// 两者**不要混在一张表的不同列里再互相比较**（混了就会差一个时区差）。
export function toMySQLDatetime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    // 解析不了就按原来的方式截（至少不会写进一个 Invalid Date）。
    return iso.slice(0, 19).replace('T', ' ');
  }
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// mysql2 returns `pool.query()` rows as `RowDataPacket[]`. The pattern
// `(rows as Array<{...}>)[0]!` shows up everywhere we extract a single row
// for a COUNT/SELECT-LIMIT-1 lookup — non-null assertion is required
// because TS doesn't narrow `rows[0]` from `T | undefined` through a cast.
// This helper centralizes the cast + lookup so callers get `T | undefined`
// directly without needing the `!`.
export function firstRow<T>(rows: unknown): T | undefined {
  return (rows as T[])[0];
}
