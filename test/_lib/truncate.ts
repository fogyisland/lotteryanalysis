// test/_lib/truncate.ts
import type { Pool } from 'mysql2/promise';

// FK-safe order: children before parents. All test files share the same
// test schema (one per `vitest` invocation, see test/global-setup.ts), so
// we don't need to truncate job batch indexes or any other state — just
// clear all rows from every table.
const TABLES = [
  'login_attempts',
  'audit_log',
  'winner_regions',
  'prize_tiers',
  'draws',
  'model_train_jobs',
  'jobs',
  'settings',
  // mcp_tokens 外键指向 users → 必须排在 users 之前清
  'mcp_tokens',
  'users',
  'games',
  'collect_plans',
  'train_plans',
  'model_predictions',
];

/**
 * Empty all tables between tests so `getTestPool()` (which is per-worker)
 * doesn't leak rows from one test into the next within the same file.
 *
 * Why `GET_LOCK('lottery_test_truncate')`: vitest runs test files in parallel
 * by default, and every worker points at the same shared schema. A TRUNCATE
 * from worker A would wipe rows mid-test in worker B. MySQL named locks give
 * us a server-side mutex: only one worker can hold the lock at a time, so
 * truncate windows are serialized across the whole vitest pool.
 *
 * The lock is **server-wide**, not per-schema: two concurrent vitest instances
 * (each with its own test schema) still queue behind each other. The timeout
 * is therefore generous — see the call site below.
 *
 * Why `SET FOREIGN_KEY_CHECKS`: tables have FKs (draws → games, prize_tiers →
 * draws, etc.) and MySQL 5.7 doesn't auto-defer them like the SQLite-era
 * `db.transaction()` did. Disabling FK checks lets us TRUNCATE in any order
 * without "cannot truncate a table referenced in a foreign key constraint".
 *
 * Why TRUNCATE over DELETE: TRUNCATE resets AUTO_INCREMENT too, so test
 * ordering doesn't matter for `id` values that get asserted (jobs.id > 0,
 * users.id > 0). DELETE doesn't reset AUTO_INCREMENT.
 *
 * Why FK checks re-enabled in finally: a crashed test could otherwise leave
 * the session with FK checks off, masking a real bug in the next test.
 *
 * Why `RELEASE_LOCK` in finally: a crashed test that died between
 * GET_LOCK and RELEASE_LOCK would otherwise hold the lock until session
 * timeout (~8h default). Releasing in finally + crash recovery bounds it.
 */
export async function truncateAllTables(pool: Pool): Promise<void> {
  // 锁等待给足 30 秒：GET_LOCK 是**服务器级**的命名锁，两个 vitest 实例（哪怕
  // 各用各的 schema）也会互相排队。5 秒在并发跑测试时容易超时 → 随机报
  // "Failed to acquire truncate lock"，看起来像业务失败，其实是排队没排上。
  const [lockResult] = await pool.query<any[]>(`SELECT GET_LOCK(?, 30) AS got`, ['lottery_test_truncate']);
  if (!lockResult?.[0]?.got) {
    throw new Error(`Failed to acquire truncate lock (got=${JSON.stringify(lockResult)})`);
  }
  try {
    await pool.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const table of TABLES) {
        await pool.query(`TRUNCATE TABLE \`${table}\``);
      }
    } finally {
      await pool.query('SET FOREIGN_KEY_CHECKS = 1');
    }
  } finally {
    await pool.query(`SELECT RELEASE_LOCK(?)`, ['lottery_test_truncate']);
  }
}
