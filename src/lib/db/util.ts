// MySQL 5.7 rejects ISO 8601 `T` format with ER_TRUNCATED_WRONG_VALUE; ISO 8601 is what
// `new Date().toISOString()` produces. The slice(0, 19) drops the milliseconds and `Z`;
// replace('T', ' ') matches MySQL's expected 'YYYY-MM-DD HH:MM:SS' format. Millisecond
// precision is lossy but jobs.finished_at is human-readable wall-clock, not measurement.
export function toMySQLDatetime(iso: string): string {
  return iso.slice(0, 19).replace('T', ' ');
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
