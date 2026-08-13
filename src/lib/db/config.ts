import type { PoolOptions } from 'mysql2/promise';

const DEFAULT_MYSQL_PORT = 3306;
const DEFAULT_POOL_SIZE = 10;

/**
 * 从 process.env 读 MySQL 连接配置。
 * 缺关键值 (HOST / USER / PASSWORD / DATABASE) 时抛错，与 SESSION_SECRET 同模式 (fail-fast)。
 * 端口和连接池大小有默认值 (3306 / 10)。
 *
 * Task 1 范围：仅暴露配置 + 校验，不创建 pool (Task 3)。
 */
export function getPoolConfig(): PoolOptions {
  const host = process.env.MYSQL_HOST;
  if (!host) {
    throw new Error('MYSQL_HOST is required');
  }

  const user = process.env.MYSQL_USER;
  if (!user) {
    throw new Error('MYSQL_USER is required');
  }

  const password = process.env.MYSQL_PASSWORD;
  if (password === undefined || password === '') {
    // 空字符串视为缺失 — root 密码场景要求显式提供空字符串以外的占位？不，生产要求必填。
    // 为对齐 SESSION_SECRET 模式：缺值抛错。
    throw new Error('MYSQL_PASSWORD is required');
  }

  const database = process.env.MYSQL_DATABASE;
  if (!database) {
    throw new Error('MYSQL_DATABASE is required');
  }

  const port = parsePort(process.env.MYSQL_PORT, DEFAULT_MYSQL_PORT);
  const connectionLimit = parsePoolSize(process.env.MYSQL_POOL_SIZE, DEFAULT_POOL_SIZE);

  return {
    host,
    port,
    user,
    password,
    database,
    connectionLimit,
    waitForConnections: true,
    // Needed by `ensureSchema()` which runs the 7-statement SCHEMA via a single
    // `pool.query()`; mysql2 defaults to single-statement. Safe here because all
    // call sites use `?` placeholders (no SQL injection surface).
    multipleStatements: true,
    // 默认即可：charset utf8mb4 / dateStrings false / timezone local
  };
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0 || n > 65535) {
    throw new Error(`MYSQL_PORT must be a valid port (got "${raw}")`);
  }
  return n;
}

function parsePoolSize(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`MYSQL_POOL_SIZE must be a positive integer (got "${raw}")`);
  }
  return n;
}
