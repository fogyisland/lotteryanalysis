// MySQL 5.7 rejects ISO 8601 `T` format with ER_TRUNCATED_WRONG_VALUE; ISO 8601 is what
// `new Date().toISOString()` produces. The slice(0, 19) drops the milliseconds and `Z`;
// replace('T', ' ') matches MySQL's expected 'YYYY-MM-DD HH:MM:SS' format. Millisecond
// precision is lossy but jobs.finished_at is human-readable wall-clock, not measurement.
export function toMySQLDatetime(iso: string): string {
  return iso.slice(0, 19).replace('T', ' ');
}
