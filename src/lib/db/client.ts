import { createPool, type Pool, type PoolConnection, type QueryValues } from 'mysql2/promise';
import { getPoolConfig } from './config';
import { SCHEMA, applyIndexes, applyMigrations } from './schema-mysql';

/**
 * MySQL 5.7 connection pool.
 *
 * `Db` is aliased to mysql2's `Pool` so existing call sites that still
 * import `import type { Db }` resolve at type-check even though their bodies
 * call `db.prepare(...)` (better-sqlite3 API) and will not compile until
 * Tasks 4-9 rewrite each consumer. That breakage is expected and parked
 * in the ledger; this alias is purely a TypeScript-level escape hatch.
 */
export type Db = Pool;

/**
 * Process-level singleton. Initialized at module-load time, so any import
 * of this module while MYSQL_HOST / MYSQL_USER / MYSQL_PASSWORD /
 * MYSQL_DATABASE is unset will throw — this is the intended fail-fast
 * (mirrors the SESSION_SECRET pattern). The pool itself is lazy: it does
 * not open a TCP connection until the first query, so importing this file
 * from CLI tooling that only wants the type is cheap as long as env is set.
 */
export const pool: Pool = createPool(getPoolConfig());

/**
 * Thin wrapper around `pool.query()` that returns just the row array.
 *
 * mysql2's `pool.query()` returns `[rows, fields]` (the OkPacket variant for
 * write statements collapses to `[OkPacket, undefined]`). This helper keeps
 * the SQLite-era ergonomics — one positional call site for "execute SQL,
 * get rows back" — by discarding `fields`. Positional `?` placeholders only:
 * mysql2's named-binding support lives on `pool.execute()` and is not used
 * here to keep call-site migration mechanical.
 */
export async function query<T = unknown>(
  sql: string,
  params?: QueryValues,
): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

/**
 * Run `fn` inside a MySQL transaction. Gets a connection from the pool,
 * begins, runs the callback, commits on success, rolls back on error
 * (and re-throws so the caller sees the original failure). The connection
 * is always released back to the pool in `finally`.
 */
export async function tx<T>(
  fn: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    try {
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    }
  } finally {
    conn.release();
  }
}

/**
 * One-time bootstrap: create tables (SCHEMA), apply post-CREATE migrations
 * (currently: add draws.batch_id on legacy MySQL instances), then create
 * the five application indexes. The order matters — applyMigrations adds
 * `draws.batch_id`, which `applyIndexes` then references via idx_draws_batch.
 *
 * NOT auto-invoked from module top level: importing this module just to
 * get a type should not touch the network. Call once at process startup
 * (vitest globalSetup in Tasks 10/11, or an instrumented boot path).
 *
 * Idempotent: safe to call on a fresh DB or one that predates any of the
 * migrations / indexes — both applyMigrations and applyIndexes gate on
 * INFORMATION_SCHEMA lookups (see schema-mysql.ts note 7).
 */
export async function ensureSchema(): Promise<void> {
  await pool.query(SCHEMA);
  await applyMigrations(pool);
  await applyIndexes(pool);
}