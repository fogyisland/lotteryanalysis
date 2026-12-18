// test/_lib/truncate.ts
import type { Pool } from 'mysql2/promise';

// FK-safe order: children before parents. All test files share the same
// test schema (one per `vitest` invocation, see test/global-setup.ts), so we
// don't need to truncate job batch indexes or any other state — just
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
  'train_queue',
  'model_predictions',
  // predict_runs 早先漏了：predictAction 的测试会写它，行会漏到别的文件里
  // （清库是全库共享的，漏清 = 跨文件串数据）。
  'predict_runs',
];

/**
 * 需要把自增 id 归零的表。
 *
 * 早先用 TRUNCATE 天然会重置 AUTO_INCREMENT，改成 DELETE 后不会了。
 * 只列**测试真的断言过 id** 的两张表（jobs.id > 0 / users.id > 0）——
 * 其余表的 id 只当不透明句柄用（插完拿 insertId 去传给别人），
 * 递增值不影响任何断言。
 *
 * 每多一张表就多一次 ALTER（实测约 60ms/张），所以只放真正需要的。
 */
const AUTO_INCREMENT_TABLES = ['jobs', 'users'];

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
 * `db.transaction()` did. Disabling FK checks lets us clear in any order
 * without "cannot truncate a table referenced in a foreign key constraint".
 *
 * Why one multi-statement query instead of 15 round trips: **往返次数才是瓶颈**。
 * 早先的实现是 15 次 `TRUNCATE`（TRUNCATE 是 DDL，要重建表与索引）逐张往返，
 * 实测单次清库要 8.9 秒 —— 而每个用例都在 beforeEach 里清一次，
 * 整个门禁的绝大部分时间都耗在这上面（不是测试本身慢）。
 * 改成一条多语句查询后实测降到 1.2 秒（快 7 倍）：
 *   · DELETE 是 DML，空表上几乎不花时间（TRUNCATE 要重建表 + 索引）
 *   · 16 张表 = 1 次往返，而不是 15 次
 * 代价：DELETE 不重置 AUTO_INCREMENT → 用 AUTO_INCREMENT_TABLES 单独补。
 *
 * Why FK checks re-enabled in the catch block: if a statement in the middle
 * fails, the trailing `SET FOREIGN_KEY_CHECKS = 1` never runs — and the
 * connection would go back to the pool with FK checks **off**, silently
 * letting later tests bypass foreign-key constraints. A crashed test could
 * otherwise leave the session with FK checks off, masking a real bug in the
 * next test.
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
    const batch = [
      'SET FOREIGN_KEY_CHECKS = 0',
      ...TABLES.map((table) => `DELETE FROM \`${table}\``),
      ...AUTO_INCREMENT_TABLES.map((table) => `ALTER TABLE \`${table}\` AUTO_INCREMENT = 1`),
      'SET FOREIGN_KEY_CHECKS = 1',
    ].join('; ');
    try {
      // 一次往返清空所有表（多语句需要 multipleStatements，getPoolConfig 已开）。
      await pool.query(batch);
    } catch (error) {
      // 中途出错 → 末尾的 SET FOREIGN_KEY_CHECKS = 1 不会执行，
      // 连接会带着「外键检查关闭」回到池子里（见上面的说明）。显式补一次。
      await pool.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
      throw error;
    }
  } finally {
    await pool.query(`SELECT RELEASE_LOCK(?)`, ['lottery_test_truncate']);
  }
}
