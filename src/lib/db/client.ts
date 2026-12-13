import { createPool, type Pool, type PoolConnection, type QueryValues } from 'mysql2/promise';
import { getPoolConfig, describeDbConfig } from './config';
import { SCHEMA, applyIndexes, applyMigrations } from './schema-mysql';
import { recordSchemaVersion } from './schema-version';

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
 * 进程级连接池（懒创建）。
 *
 * 为什么懒创建：初始化向导第 ① 页要在运行时写入数据库连接配置
 * （data/db.json）。若在模块顶层就 createPool，配置会被「导入那一刻」的值
 * 钉死，之后改配置也不生效。现在改成第一次查询时才建池，写完配置调
 * `resetPool()` 就能热切换，不用重启服务。
 */
let poolInstance: Pool | null = null;

/** 当前连接池（没有就按当前配置创建）。 */
export function getPool(): Pool {
  if (!poolInstance) {
    poolInstance = createPool(getPoolConfig());
  }
  return poolInstance;
}

/**
 * 丢弃当前连接池（换配置后调用）。
 *
 * 旧池会被关闭；正在跑的查询会失败，调用方需要重试。
 */
export function resetPool(): void {
  const previous = poolInstance;
  poolInstance = null;
  if (previous) {
    void previous.end().catch(() => {
      // 关不掉也没关系：进程退出时会回收。
    });
  }
}

/**
 * 连接池（保持 `pool.query(...)` 的既有调用方式）。
 *
 * 用 Proxy 把属性访问转发到「当前」的池，这样 resetPool() 之后所有
 * 拿到的引用依然指向新池 —— 不必逐个改调用点。
 */
export const pool: Pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const real = getPool();
    const value = Reflect.get(real, prop);
    return typeof value === 'function' ? value.bind(real) : value;
  },
}) as Pool;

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
  // 结构版本记账：只有**全部成功**才记（记了就是骗人）。
  // 记完后台「系统状态」页就能看到「数据库版本 vs 程序期望版本」。
  await recordSchemaVersion(pool);
}